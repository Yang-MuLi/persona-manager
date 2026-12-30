import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { checkPhoto, checkDimensions, compact, finishPng, inputLimit, inspectFile, inspectPng, isPng, readPng } from '../dist/png.js';
import { emptyProfile, selectText, turn } from '../dist/profile.js';
import { normalizeBook, orientBook } from '../dist/lore.js';
import { chunk, exact, png, tag } from './fixtures.mjs';
import { work } from '../dist/jobs.js';
import { lore, v2, v3 } from './demo.mjs';

const inspect = bytes => inspectPng(exact(bytes));
const card = chunks => inspect(png(chunks)).read();
const plain = png();
const signature = plain.subarray(0, 8);
const header = plain.subarray(8, 33);
const pixels = plain.subarray(33, -12);
const end = plain.subarray(-12);

test('mixed character/native books stay disabled across real PNG import and export', async () => {
    const book = { name: 'Index', description: 'Notes', entries: [
        { id: 8, name: 'Closed', priority: 0, keys: ['甲'], key: [], content: '{{char}}', enabled: false, constant: true },
    ] };
    const incoming = card([tag('ccv3', { ...v3, data: { ...v3.data, character_book: book } })]);
    assert.equal(incoming.book.entries[0].enabled, false);
    const pngFile = inspect(plain).image(incoming.profile, orientBook(incoming.book, turn));
    const exported = inspectPng(await pngFile.arrayBuffer()).read();
    assert.deepEqual(exported.book, incoming.book);
    assert.deepEqual(exported.book.entries[0].keys, ['甲']);
    assert.equal(exported.book.entries[0].id, 8);
});

// Independent PNG framing and Base64 checks prevent reader/writer bugs from hiding each other.
async function unpack(blob) {
    assert.equal(blob.type, 'image/png');
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.deepEqual(bytes.subarray(0, 8), signature);
    const result = [];
    let i = 8;
    while (i < bytes.length) {
        const n = bytes.readUInt32BE(i);
        const type = bytes.toString('ascii', i + 4, i + 8);
        const payload = bytes.subarray(i + 8, i + 8 + n);
        const expected = bytes.readUInt32BE(i + 8 + n);
        assert.equal(crc32(bytes.subarray(i + 4, i + 8 + n)), expected, type);
        result.push({ type, payload });
        i += n + 12;
    }
    assert.equal(i, bytes.length);
    assert.equal(result.at(-1).type, 'IEND');
    return result;
}

function standardCard(chunks) {
    const data = chunks.filter(c => c.type === 'tEXt');
    assert.equal(data.length, 1);
    const text = data[0].payload.toString('ascii');
    assert.equal(text.slice(0, 6), 'chara\0');
    const bytes = Buffer.from(text.slice(6), 'base64');
    assert.equal(bytes.toString('base64') === text.slice(6), true);
    return JSON.parse(bytes.toString('utf8'));
}

test('chara accepts V1 and V2, independent of capitalization', () => {
    assert.equal(card([tag('ChArA', { name: 'Alex', description: 'A' })]).format, 'V1');
    assert.equal(card([tag('chara', v2)]).format, 'V2');
    assert.equal(card([tag('CCV3', v3)]).format, 'V3');
});

test('ccv3 takes priority regardless of chunk order or stale V2 content', () => {
    const old = tag('chara', { name: 'Older' });
    const next = tag('ccv3', { ...v3, data: { ...v3.data, name: '新版' } });
    for (const chunks of [[old, next], [next, old]]) {
        const result = card(chunks);
        assert.equal(result.format, 'V3');
        assert.equal(result.profile.name, '新版');
        assert.equal(result.book.entries.length, 2);
    }
});

test('a malformed high-priority envelope cannot revive either its own mirror or the other PNG block', async () => {
    for (const data of [null, false, [], 'not an object']) {
        const bad = tag('ccv3', { ...v3, name: '旧身份', description: '旧正文', creatorcomment: '旧注释', data });
        const bytes = png([tag('chara', v2), bad]);
        assert.throws(() => inspect(bytes).read(), { message: 'badText' });
        const doc = await inspectFile(segmented(bytes, 1));
        await assert.rejects(doc.read(), { message: 'badText' });
    }
});

test('an exported card never inherits annotations from a differently named PNG mirror', async () => {
    for (const [key, spec] of [['chara', v2.spec], ['ccv3', v3.spec]]) {
        const incoming = card([tag(key, { spec, name: '甲', creatorcomment: '旧注释', tags: ['旧标签'],
            data: { name: '乙', description: '乙的描述' } })]);
        const output = await work({ kind: 'save', image: new Blob([plain]), person: incoming.profile }, new AbortController().signal);
        const { data } = standardCard(await unpack(output.png));
        assert.equal(data.name, '乙');
        assert.equal(data.description, '乙的描述');
        assert.equal(data.creator_notes, '');
        assert.deepEqual(data.tags, []);
    }
});

test('a CRC-valid but undecodable pixel stream cannot be exported or archived', async () => {
    const person = { ...emptyProfile(), name: '校验' };
    const raw = inflateSync(pixels.subarray(8, -4));
    const wrongFilter = Buffer.from(raw);
    wrongFilter[raw.length / 2] = 5;
    for (const data of [Buffer.from('not zlib'), pixels.subarray(8, -6), deflateSync(raw.subarray(1)),
        deflateSync(Buffer.concat([raw, Buffer.of(0)])), deflateSync(wrongFilter)]) {
        const bytes = Buffer.concat([signature, header, chunk('IDAT', data), end]);
        const image = new Blob([bytes]);
        // Every fixture has valid PNG chunk lengths and checksums. Failure must come from the pixel stream.
        assert.doesNotThrow(() => inspect(bytes));
        await assert.rejects(work({ kind: 'save', image, person }, new AbortController().signal), { message: 'badPng' });
        for (const chunks of [inspectPng(exact(bytes), image, true), await inspectFile(segmented(bytes, 2), true)]) {
            await assert.rejects(finishPng({ kind: 'save', image, person, archive: {} }, chunks), { message: 'badPng' });
        }
    }
});

test('a single export verifies the expected image size before checking or writing pixels', async () => {
    const person = { ...emptyProfile(), name: '校验' };
    const expectedSize = { width: 5, height: 4, format: 'png' };
    for (const bytes of [plain, Buffer.concat([signature, header, chunk('IDAT', Buffer.of(0)), end])]) {
        const image = new Blob([bytes]);
        await assert.rejects(work({ kind: 'save', image, person, expectedSize }, new AbortController().signal), { message: 'artMissing' });
    }
    await assert.rejects(work({ kind: 'save', image: new Blob([plain]), person,
        expectedSize: { width: 4, height: 4, format: 'jpg' } }, new AbortController().signal), { message: 'artMissing' });
    const result = await work({ kind: 'save', image: new Blob([plain]), person, expectedSize: { ...expectedSize, width: 4 } },
        new AbortController().signal);
    const card = standardCard(await unpack(result.png));
    assert.equal(card.data.extensions.personaManager.backupFrame, undefined);
    assert.doesNotMatch(JSON.stringify(card), /expectedSize/);
});

test('pixel checks preserve split IDATs, packed grayscale and 16-bit channels across row boundaries', async () => {
    const person = { ...emptyProfile(), name: '像素' };
    for (const [bits, color, channels] of [[1, 0, 1], [2, 0, 1], [4, 0, 1], [8, 2, 3], [16, 4, 2], [16, 6, 4]]) {
        const width = 257, height = 67;
        const ihdr = Buffer.from(header.subarray(8, -4));
        ihdr.writeUInt32BE(width);
        ihdr.writeUInt32BE(height, 4);
        ihdr.set([bits, color], 8);
        const stride = Math.ceil(width * bits * channels / 8) + 1;
        const raw = Buffer.alloc(stride * height);
        for (let i = 0; i < height; i++) raw[i * stride] = i % 5;
        const data = deflateSync(raw, { level: 0 });
        const bytes = Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', data.subarray(0, 1)),
            chunk('IDAT', Buffer.alloc(0)), chunk('IDAT', data.subarray(1, -3)), chunk('IDAT', data.subarray(-3)), end]);
        const job = { kind: 'save', person, image: new Blob([bytes]), archive: {} };
        for (const doc of [inspectPng(exact(bytes), undefined, true), await inspectFile(segmented(bytes, 4093), true)]) {
            const saved = await finishPng(job, doc);
            const output = await saved.png.arrayBuffer();
            assert.equal(saved.crc32, crc32(new Uint8Array(output)));
            assert.deepEqual(Buffer.from(await inspectPng(output).image().arrayBuffer()), bytes);
        }
    }
});

test('fragmented IDATs are batched without changing the input, output or decompression limit', async t => {
    const width = 513, height = 389, stride = width * 3 + 1, window = 256 * 1024;
    const ihdr = Buffer.from(header.subarray(8, -4));
    ihdr.writeUInt32BE(width);
    ihdr.writeUInt32BE(height, 4);
    const raw = Buffer.alloc(stride * height);
    for (let row = 0; row < height; row++) raw[row * stride] = row % 5;
    const encode = () => {
        const z = deflateSync(raw, { level: 0 });
        // The first window stops between two chunks. Then thousands of one-byte chunks precede a long tail.
        const boundary = window - 6;
        const parts = [signature, chunk('IHDR', ihdr), chunk('IDAT', z.subarray(0, boundary)), chunk('IDAT', Buffer.alloc(0))];
        for (let i = boundary; i < boundary + 2048; i++) parts.push(chunk('IDAT', z.subarray(i, i + 1)));
        return Buffer.concat([...parts, chunk('IDAT', z.subarray(boundary + 2048)), end]);
    };
    const bytes = encode(), buffer = exact(bytes), person = { ...emptyProfile(), name: '分块' };
    const slices = [], blocks = [];
    const image = new class extends Blob {
        slice(a, b) { slices.push(b - a); return super.slice(a, b); }
    }([bytes]);
    const native = globalThis.DecompressionStream;
    t.after(() => { globalThis.DecompressionStream = native; });
    globalThis.DecompressionStream = class {
        constructor(format) {
            const tap = new TransformStream({ transform(chunk, sink) { blocks.push(chunk.length); sink.enqueue(chunk); } });
            this.writable = tap.writable;
            this.readable = tap.readable.pipeThrough(new native(format));
        }
    };
    const job = { kind: 'save', image, archive: {}, person };
    for (const [doc, streamed] of [[inspectPng(buffer, undefined, true), false], [await readPng(image, job), false],
        [await inspectFile(image, true), true]]) {
        slices.length = blocks.length = 0;
        const result = await finishPng(job, doc);
        assert.ok(blocks.length > 0 && blocks.length < 50 && Math.max(...blocks) <= 16384);
        if (streamed) assert.ok(slices.length > 0 && slices.length <= 4 && Math.max(...slices) <= window);
        else assert.deepEqual(slices, []);
        const output = await result.png.arrayBuffer();
        assert.equal(result.crc32, crc32(new Uint8Array(output)));
        assert.deepEqual(Buffer.from(await inspectPng(output).image().arrayBuffer()), bytes);
        assert.deepEqual(Buffer.from(buffer), bytes);
    }
    raw[(height - 1) * stride] = 5;
    const broken = encode();
    assert.equal(broken.length, bytes.length);
    for (const doc of [inspect(broken), await inspectFile(new Blob([broken])), inspectPng(buffer, new Blob([broken]))]) {
        await assert.rejects(doc.verifyPixels(), { message: 'badPng' });
    }
});

test('palette, interlaced and legacy browsers validate clean pixels with one disposable bitmap', async t => {
    const bitmap = globalThis.createImageBitmap, decompress = globalThis.DecompressionStream;
    t.after(() => {
        if (bitmap) globalThis.createImageBitmap = bitmap;
        else delete globalThis.createImageBitmap;
        globalThis.DecompressionStream = decompress;
    });
    const person = { ...emptyProfile(), name: '像素' };
    const decoded = [];
    let closed = 0;
    globalThis.createImageBitmap = async (image, options) => {
        const chunks = await unpack(image);
        decoded.push({ options, types: chunks.map(c => c.type) });
        inflateSync(Buffer.concat(chunks.filter(c => c.type === 'IDAT').map(c => c.payload)));
        return { width: 1, height: 1, close() { closed++; } };
    };
    const send = bytes => work({ kind: 'save', person, image: new Blob([bytes]) }, new AbortController().signal);
    for (const indexed of [true, false]) {
        const ihdr = Buffer.from(header.subarray(8, -4));
        ihdr.writeUInt32BE(1);
        ihdr.writeUInt32BE(1, 4);
        if (indexed) ihdr[9] = 3;
        else ihdr[12] = 1;
        await send(Buffer.concat([signature, chunk('IHDR', ihdr), ...(indexed ? [chunk('PLTE', Buffer.of(1, 2, 3))] : []),
            chunk('IDAT', deflateSync(Buffer.alloc(indexed ? 2 : 4))), tag('chara', v2), end]));
    }
    globalThis.DecompressionStream = undefined;
    await send(png([tag('ccv3', v3)]));
    await assert.rejects(send(Buffer.concat([signature, header, chunk('IDAT', Buffer.of(0)), end])), { message: 'badPng' });
    assert.equal(decoded.length, 4);
    assert.equal(closed, 3);
    for (const { options, types } of decoded) {
        assert.equal(options.resizeWidth, 1);
        assert.equal(options.resizeHeight, 1);
        assert.ok(!types.includes('tEXt'));
    }
});

test('plain PNG can be used for a portrait but has no card payload', async () => {
    assert.equal(isPng(plain), true);
    const image = inspect(plain);
    assert.throws(() => image.read(), { message: 'notCard' });
    const output = Buffer.from(await image.image().arrayBuffer());
    assert.deepEqual(output, plain);
});

test('color profile, transparency key and multiple pixel chunks keep their order', async () => {
    const data = pixels.subarray(8, -4);
    const image = Buffer.concat([
        signature, header, chunk('sRGB', Buffer.of(0)), chunk('tRNS', Buffer.of(0, 9, 0, 87, 0, 180)),
        chunk('IDAT', data.subarray(0, 5)), chunk('IDAT', data.subarray(5)), end,
    ]);
    const saved = inspect(image).image({ ...emptyProfile(), name: 'A' });
    const result = inspectPng(await saved.arrayBuffer()).image();
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), image);
});

test('the original linear RGB profile stays paired with its pixels in clean PNGs, exports and backups', async () => {
    // Synthetic linear RGB matrix profile from the color regression card. The first two NULs delimit name and method.
    const profile = Buffer.from(
        'TGluZWFyIFJHQgAAeJydkLFOAkEURc9oYUhMsEBCOYWtvTWQ0FCYxQKo3B03uAnsboZB4APobEj4AIy/' +
        'YPQX7CVWFNbGwoqaDIPZRrfwNO/k5ibv5YH4Ajg4gUFstNeoynanK48+EQh2+GqYksvm3XXfzvN7v1K4' +
        'CYcK+AYSlWoD4hooj01qfQKUdLvTBXFvved8aT1w/rTrXHk1EK/Acc/5ynrg/MP6fpfltDWNzW1oIiWb' +
        'URz6WnqN6j/uz8WEE2Pn5SjoR0rWk4EfxYD9sWtkv8uy5BEuNnA4z7JgAS8zqKyz7OwBijN4XqmRvvvZ' +
        '+ZdvATPBRAw=', 'base64');
    const icc = inflateSync(profile.subarray(profile.indexOf(0) + 2));
    assert.equal(icc.readUInt32BE(0), icc.length);
    assert.equal(icc.toString('ascii', 36, 40), 'acsp');
    const original = png([], 4, () => [32, 67, 103]);
    const idat = original.subarray(33, -12);
    const bytes = Buffer.concat([signature, header, chunk('iCCP', profile), chunk('iTXt', Buffer.from('PRIVATE')),
        idat, tag('ccv3', v3), tag('chara', v2), end]);
    const clean = Buffer.concat([signature, header, chunk('iCCP', profile), idat, end]);
    const image = new Blob([bytes]);
    const person = { ...emptyProfile(), name: 'Color' };
    const frame = { width: 4, height: 4, crop: { x: 1, y: 1, size: 3 } };
    for (const doc of [inspectPng(exact(bytes), undefined, true), inspectPng(exact(bytes), image, true),
        await inspectFile(segmented(bytes, 1), true)]) {
        assert.equal(doc.hasIcc, true);
        assert.deepEqual(Buffer.from(await doc.image().arrayBuffer()), clean);
        for (const crop of [undefined, frame]) {
            const output = await finishPng({ kind: 'save', image, person, archive: { frame: crop } }, doc);
            const parts = await unpack(output.png);
            assert.deepEqual(parts.map(c => c.type), ['IHDR', 'iCCP', 'IDAT', 'tEXt', 'IEND']);
            assert.deepEqual(parts[1].payload, profile);
            assert.deepEqual(parts[2].payload, idat.subarray(8, -4));
            assert.deepEqual(standardCard(parts).data.extensions.personaManager.backupFrame, crop);
            assert.equal(output.crc32, crc32(new Uint8Array(await output.png.arrayBuffer())));
        }
    }
    const single = await work({ kind: 'save', image, person, fullResolution: true }, new AbortController().signal);
    assert.equal(single.crc32, undefined);
    assert.deepEqual(Buffer.from(await inspectPng(await single.png.arrayBuffer()).image().arrayBuffer()), clean);
    bytes[bytes.indexOf(profile) + 20] ^= 1;
    assert.throws(() => inspect(bytes), { message: 'badCrc' });
    await assert.rejects(inspectFile(segmented(bytes, 5)), { message: 'badCrc' });
});

test('portrait and re-export strip old card metadata without changing pixel data or input', async () => {
    const input = png([
        tag('chara', v2), tag('ccv3', v3),
        chunk('eXIf', Buffer.from('EXIF_MARK')),
        chunk('tEXt', Buffer.from('Comment\0PRIVATE_MARK')),
        chunk('iTXt', Buffer.from('Comment\0\0\0\0\0TEXT_MARK')),
    ]);
    const original = Buffer.from(input);
    const buffer = exact(input);
    const doc = inspectPng(buffer);
    const portrait = await unpack(doc.image());
    assert.deepEqual(portrait.map(c => c.type), ['IHDR', 'IDAT', 'IEND']);
    assert.deepEqual(inflateSync(portrait[1].payload), inflateSync(pixels.subarray(8, -4)));
    const profile = { ...emptyProfile(), name: 'New', body: '{{user}} reads.' };
    const encoded = await unpack(doc.image(profile));
    assert.deepEqual(encoded.map(c => c.type), ['IHDR', 'IDAT', 'tEXt', 'IEND']);
    assert.deepEqual(encoded[1].payload, portrait[1].payload);
    const payload = standardCard(encoded);
    assert.equal(payload.spec, 'chara_card_v2');
    assert.equal(payload.data.name, 'New');
    assert.equal(payload.data.description, '{{char}} reads.');
    assert.equal('character_book' in payload.data, false);
    assert.doesNotMatch(JSON.stringify(payload), /SKIP_|EXIF_MARK|PRIVATE_MARK|TEXT_MARK/);
    assert.deepEqual(Buffer.from(buffer), original);
    assert.equal(doc.read().format, 'V3');
});

test('Unicode, multiline text and long payloads survive standard PNG + V2 round trips', async () => {
    const source = inspect(plain);
    for (const suffix of ['', 'A', 'AB']) {
        const profile = {
            name: 'Café · 航海', title: '案内係 🗺️', position: 4, depth: 31, role: 2,
            body: '{{user}} → {{char}}\n\n' + '記録 🌍 / café / 한글 / سطر\n'.repeat(3000) + suffix,
        };
        const output = source.image(profile);
        const data = standardCard(await unpack(output)).data;
        assert.equal(data.description === turn(profile.body), true);
        const read = inspectPng(await output.arrayBuffer()).read();
        assert.equal(read.format, 'V2');
        assert.equal(read.fromManager, true);
        assert.deepEqual({ ...read.profile, body: selectText(read, true, true) }, profile);
    }
});

test('the same avatar can produce a linked or private card on demand', async () => {
    const doc = inspect(png([tag('chara', v2)]));
    const profile = { ...emptyProfile(), name: 'A' };
    const book = orientBook(normalizeBook(lore, 'Book'), turn);
    const linked = doc.image(profile, book);
    const restricted = doc.image(profile);
    const publicPayload = standardCard(await unpack(linked)).data.character_book;
    assert.equal(publicPayload.entries[0].content, lore.entries[0].content);
    assert.equal(publicPayload.entries[1].keys[0], lore.entries[1].keys[0]);
    assert.equal(standardCard(await unpack(restricted)).data.character_book, undefined);
    const roundTrip = inspectPng(await linked.arrayBuffer()).read();
    assert.deepEqual(orientBook(roundTrip.book, turn), book);
    assert.equal(inspectPng(await restricted.arrayBuffer()).read().book, undefined);
});

test('duplicate card keywords, invalid Base64, UTF-8 or JSON cannot silently select another card', () => {
    for (const key of ['chara', 'ccv3']) {
        assert.throws(() => card([tag(key, v2), tag(key.toUpperCase(), v3)]), { message: 'duplicate' });
    }
    const invalid = ['!!!!', Buffer.from([0xff, 0xfe]).toString('base64'), Buffer.from('{').toString('base64')];
    for (const value of invalid) {
        const broken = chunk('tEXt', Buffer.from('ccv3\0' + value));
        assert.throws(() => card([tag('chara', v2), broken]), { message: 'badText' });
    }
    assert.throws(() => card([tag('other', v3)]), { message: 'notCard' });
});

test('invalid signature, framing, missing pixels, trailing data and CRC fail early', () => {
    const badSignature = Buffer.from(plain);
    badSignature[0] = 0;
    assert.equal(isPng(badSignature), false);
    const noPixels = chunk('IDAT', Buffer.alloc(0));
    for (const bytes of [
        badSignature, plain.subarray(0, -1), plain.subarray(0, -12), Buffer.concat([plain, end]),
        Buffer.concat([signature, pixels, end]), Buffer.concat([signature, header, header, pixels, end]),
        Buffer.concat([signature, header, noPixels, end]), Buffer.concat([signature, header, pixels, chunk('IEND', Buffer.of(1))]),
    ]) assert.throws(() => inspect(bytes), { message: 'badPng' });
    const broken = png([tag('ccv3', v3)]);
    broken[broken.length - 17] ^= 1;
    assert.throws(() => inspect(broken), { message: 'badCrc' });
});

test('pixel, file and chunk limits reject unreasonable inputs prior to image decoding', () => {
    assert.doesNotThrow(() => checkDimensions(5000, 4000));
    assert.doesNotThrow(() => checkDimensions(12288, 1));
    for (const [w, h] of [[0, 1], [1, 0], [5001, 4000], [12289, 1], [1, 12289]]) {
        assert.throws(() => checkDimensions(w, h), { message: 'dimensions' });
    }
    const huge = Buffer.from(header.subarray(8, -4));
    huge.writeUInt32BE(20000);
    assert.throws(() => inspect(Buffer.concat([signature, chunk('IHDR', huge), pixels, end])), { message: 'dimensions' });
    assert.throws(() => inspectPng(new ArrayBuffer(inputLimit + 1)), { message: 'tooLarge' });
    assert.throws(() => inspect(png(Array(8192).fill(chunk('tEXt', Buffer.alloc(0))))), { message: 'badPng' });
});

test('a PNG at the chunk limit can gain one card block and remain readable', async () => {
    const empty = chunk('IDAT', Buffer.alloc(0));
    const person = { ...emptyProfile(), name: 'Boundary' };
    for (const count of [8191, 8192]) {
        // The fixture also contains IHDR, a non-empty IDAT, and IEND.
        const source = png(Array(count - 3).fill(empty));
        const card = inspect(source).image(person);
        const saved = inspectPng(await card.arrayBuffer());
        assert.equal(saved.read().profile.name, person.name);
        assert.deepEqual(Buffer.from(await saved.image().arrayBuffer()), source);
        const second = await inspectFile(saved.image({ ...person, name: 'Replaced' }));
        assert.equal((await second.read()).profile.name, 'Replaced');
    }
    const extra = Array(8190).fill(empty);
    for (const input of [png(extra), png([...extra, tag('chara', v2)]),
        png([...extra.slice(1), tag('chara', v2), tag('ccv3', v3)])]) {
        assert.throws(() => inspect(input), { message: 'badPng' });
        await assert.rejects(inspectFile(new Blob([input])), { message: 'badPng' });
    }
});

test('encoded card text has an independent limit even for a tiny portrait', () => {
    // The compressed image stays small. Incoming and outgoing metadata are bounded separately.
    const limit = 8 * 1024 * 1024;
    const encoded = Buffer.alloc(6 + limit + 1, 65);
    encoded.write('chara\0', 0, 'ascii');
    const oversized = inspect(png([chunk('tEXt', encoded)]));
    assert.throws(() => oversized.read(), { message: 'tooMuchText' });
    const book = normalizeBook(lore, 'Book');
    book.entries[0].content = '文'.repeat(limit / 4);
    assert.throws(() => inspect(plain).image({ ...emptyProfile(), name: 'A' }, book), { message: 'tooMuchText' });
});

test('sliced Blob and copied PNG paths preserve only verified chunks, including unaligned IDATs', async () => {
    const skip = chunk('tEXt', Buffer.from('note\0private'));
    for (const n of [1,2,3,4,5,15,16,17,1023,4096]) {
        const compressed = pixels.subarray(8,-4);
        const input = Buffer.concat([signature,header,skip,chunk('IDAT',compressed.subarray(0,1)),
            chunk('IDAT',compressed.subarray(1)),chunk('aaAa',Buffer.alloc(n)),tag('chara',v2),end]);
        const copy = inspect(input);
        const slices = inspectPng(exact(input),new Blob([input]));
        for (const person of [undefined,{ ...emptyProfile(), name:'测试' }]) {
            const actual = slices.image(person);
            assert.deepEqual(Buffer.from(await actual.arrayBuffer()),Buffer.from(await copy.image(person).arrayBuffer()));
            assert.ok((await unpack(actual)).every(p=>['IHDR','IDAT','tEXt','IEND'].includes(p.type)));
        }
    }
    assert.throws(() => inspectPng(exact(plain),new Blob([])),{message:'badPng'});
});

test('small exports shed the large metadata backing a borrowed Blob, including subsequent ZIP entries', async () => {
    const used = [];
    class TrackingBlob extends Blob {
        slice(start, end) { used.push([start, end]); return super.slice(start, end); }
    }
    const image = new TrackingBlob([png([tag('chara', { name: 'Old', description: '海'.repeat(90000) })])]);
    const job = { kind: 'save', image, person: { ...emptyProfile(), name: 'New' }, archive: {} };
    const doc = await readPng(image, job);
    const first = await finishPng(job, doc), second = doc.save({ ...job.person, name: 'Other' });
    assert.equal(used.length, 0);
    for (const [file, name] of [[first, 'New'], [second, 'Other']]) {
        const data = await file.png.arrayBuffer();
        assert.equal(crc32(new Uint8Array(data)), file.crc32);
        assert.equal(inspectPng(data).read().profile.name, name);
        assert.deepEqual(Buffer.from(await inspectPng(data).image().arrayBuffer()), plain);
    }
    // Keep ordinary portraits shareable. An independent Blob still supplies the pixels being verified.
    const portrait = new TrackingBlob([plain]);
    await readPng(portrait, { ...job, image: portrait });
    assert.ok(used.length > 0);
    const invalid = Buffer.from(await image.arrayBuffer());
    invalid[41] ^= 1;
    await assert.rejects(inspectPng(await image.arrayBuffer(), new Blob([invalid])).verifyPixels(), { message: 'badPng' });
});

test('CRC agrees with zlib for odd offsets and lengths, and corruption inside pixel chunks is rejected', () => {
    for (let n=0; n<80; n++) {
        const payload=Buffer.from(Array.from({ length:n },(_,i)=>(i*59+n)%256));
        const data=Buffer.concat([signature,header,chunk('aaAa',payload),pixels,end]);
        assert.doesNotThrow(()=>inspect(data));
        data[33+12+n+8]^=1;
        assert.throws(()=>inspect(data),{message:'badCrc'});
    }
});

test('Base64 writes match independent bytes at segment and padding boundaries', async () => {
    const profile={ ...emptyProfile(), name:'Test' };
    const from = (await unpack(inspect(plain).image(profile))).find(row=>row.type==='tEXt');
    const size = Buffer.from(from.payload.subarray(6).toString('ascii'),'base64').byteLength;
    for (const len of [12288,24576,49152]) {
        for (const diff of [-2,-1,0,1,2]) {
            const p={...profile,body:'a'.repeat(len-size+diff)};
            const blob=inspect(plain).image(p);
            const encoded = (await unpack(blob)).find(c=>c.type==='tEXt').payload.subarray(6).toString('ascii');
            const raw = Buffer.from(encoded,'base64');
            assert.equal(raw.length,len+diff);
            assert.equal(raw.toString('base64'),encoded);
            assert.equal(inspectPng(await blob.arrayBuffer()).read().profile.body,p.body);
        }
    }
});

test('native and fallback encoders write identical UTF-8 card bytes without intermediate binary strings', async t => {
    const proto = Uint8Array.prototype;
    const saved = Object.getOwnPropertyDescriptor(proto, 'toBase64');
    t.after(() => {
        if (saved) Object.defineProperty(proto, 'toBase64', saved);
        else delete proto.toBase64;
    });
    t.mock.method(globalThis, 'btoa', () => assert.fail('unexpected binary string'));
    const sizes = [];
    function native() { sizes.push(this.length); return Buffer.from(this).toString('base64'); }
    for (const extra of ['', 'A', 'AB']) {
        const person = { ...emptyProfile(), name: '河', body: '𠮷野🌊 {{user}}'.repeat(2700) + extra };
        const encode = async value => {
            Object.defineProperty(proto, 'toBase64', { configurable: true, value });
            return Buffer.from(await inspect(plain).image(person).arrayBuffer());
        };
        const fallback = await encode(undefined);
        assert.deepEqual(fallback, await encode(native));
        assert.equal(inspect(fallback).read().profile.body, turn(person.body));
    }
    assert.ok(sizes.length > 3 && sizes.every(n => n <= 12288));
});

function jpeg(width, height, length=2, marker=0xc0) {
    const app=Buffer.alloc(length+2);
    app.set([255,225]);app.writeUInt16BE(length,2);
    const sof=Buffer.from([255,marker,0,11,8,0,0,0,0,1,1,0x11,0,255,217]);
    sof.writeUInt16BE(height,5);sof.writeUInt16BE(width,7);
    return new Blob([Uint8Array.from([255,216]),app,sof],{type:'image/jpeg'});
}
function webp(kind,w,h) {
    const bytes=Buffer.alloc(30);
    bytes.write('RIFF');bytes.writeUInt32LE(22,4);bytes.write('WEBP'+kind,8);bytes.writeUInt32LE(10,16);
    if(kind==='VP8L') {bytes[20]=0x2f;bytes.writeUInt32LE((w-1)|((h-1)<<14),21)}
    if(kind==='VP8X') {bytes.writeUIntLE(w-1,24,3);bytes.writeUIntLE(h-1,27,3)}
    if(kind==='VP8 ') {bytes.set([0x9d,1,0x2a],23);bytes.writeUInt16LE(w,26);bytes.writeUInt16LE(h,28)}
    return new Blob([bytes],{type:'image/webp'});
}

test('JPEG baseline and progressive photos skip long APP segments before decode', async () => {
    for(const offset of [2,4085,4092,4096,65000]) {
        for (const kind of [0xc0,0xc2]) {
            assert.equal(await checkPhoto(jpeg(5000,4000,offset,kind)),'photo');
            await assert.rejects(checkPhoto(jpeg(5001,4000,offset,kind)),{message:'dimensions'});
        }
    }
    for (const length of [4095,8192,16384]) {
        const source=jpeg(13,17);
        const padded=new Blob([source.slice(0,2),Buffer.alloc(length,255),source.slice(2)]);
        assert.equal(await checkPhoto(padded),'photo');
    }
    const image = jpeg(8000,6000,63000);
    let bytes=0;
    await assert.rejects(checkPhoto({size:image.size,slice(start,end){
        const part=image.slice(start,end);bytes+=part.size;return part;
    }}),{message:'dimensions'});
    assert.ok(bytes<=8192);
    await assert.rejects(checkPhoto(new Blob([Uint8Array.from([255,216,255,225,0,1,0,0,0,0,0,0])])),{message:'badPng'});
});

test('VP8, VP8L and VP8X dimensions are checked before decode; other file types are rejected', async () => {
    for(const kind of ['VP8 ','VP8L','VP8X']) {
        assert.equal(await checkPhoto(webp(kind,480,640)),'photo');
        await assert.rejects(checkPhoto(webp(kind,12289,1)),{message:'dimensions'});
        await assert.rejects(checkPhoto(webp(kind,6000,5000)),{message:'dimensions'});
    }
    assert.equal(await checkPhoto(new Blob([plain])),'png');
    await assert.rejects(checkPhoto(webp('XXXX',20,30)),{message:'badPng'});
    await assert.rejects(checkPhoto(new Blob(['bad'])),{message:'photoType'});
    await assert.rejects(checkPhoto({ size:inputLimit+1 }),{message:'tooLarge'});
});

// Force unaligned chunks and a stream without BYOB support, including a split after every byte.
function segmented(bytes, size, reported = bytes.length) {
    const blob = new Blob([bytes]);
    let offset = 0;
    const stream = new ReadableStream({
        pull(controller) {
            if (offset >= bytes.length) return controller.close();
            const block = bytes.subarray(offset, offset + size);
            offset += block.length;
            const padded = new Uint8Array(block.length + 7);
            padded.set(block, 3);
            controller.enqueue(padded.subarray(3, 3 + block.length));
        },
    });
    return { size: reported, stream: () => stream, slice: (a, b) => blob.slice(a, b) };
}

test('ZIP CRC matches zlib for retained PNG chunks, replacement metadata and uneven streams', async () => {
    let state = 12345;
    const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 24;
    const book = normalizeBook(lore, 'Book');
    const person = { ...emptyProfile(), name: '备份', body: '旅人'.repeat(2100), notes: 'New', tags: ['旅行'] };
    for (const [side, segment] of [[4, 1], [40, 17], [172, 65531]]) {
        const original = png([], side, () => [random(), random(), random()]);
        const data = original.subarray(41, -16), parts = [original.subarray(0, 33),
            chunk('sRGB', Buffer.of(0)), chunk('eXIf', Buffer.from('DROP_ME')), chunk('IDAT', Buffer.alloc(0))];
        for (let offset = 0; offset < data.length;) {
            const length = 1 + random() * random();
            parts.push(chunk('IDAT', data.subarray(offset, offset + length)));
            offset += length;
        }
        const bytes = Buffer.concat([...parts, tag('chara', v2), tag('ccv3', v3), end]);
        const frame = { width: side, height: side, crop: { x: 0, y: 0, size: side } };
        const direct = inspect(bytes).save(person, book, frame);
        assert.equal(direct.crc32, undefined);
        const expected = Buffer.from(await direct.png.arrayBuffer());
        assert.equal(expected.includes('DROP_ME'), false);
        assert.equal(inspect(expected).read().profile.notes, 'New');
        for (const doc of [inspectPng(exact(bytes), undefined, true), inspectPng(exact(bytes), new Blob([bytes]), true),
            await inspectFile(segmented(bytes, segment), true)]) {
            assert.equal(doc.hasExif, true);
            const saved = doc.save(person, book, frame);
            assert.equal(saved.crc32, crc32(expected));
            assert.equal(inspect(expected).hasExif, false);
            assert.deepEqual(Buffer.from(await saved.png.arrayBuffer()), expected);
            const next = doc.save({ ...person, body: '' });
            assert.equal(next.crc32, crc32(new Uint8Array(await next.png.arrayBuffer())));
        }
        // Even discarded chunks must pass CRC checks before a backup can be trusted.
        bytes[bytes.indexOf('DROP_ME')] ^= 1;
        assert.throws(() => inspectPng(exact(bytes), undefined, true), { message: 'badCrc' });
        await assert.rejects(inspectFile(segmented(bytes, segment), true), { message: 'badCrc' });
    }
});

test('streaming and in-memory readers agree when the header, CRC and keywords straddle chunks', async () => {
    const bytes = png([tag('chara', {name:'old'}), chunk('eXIf',Buffer.from('private')), tag('CCV3',v3)]);
    const reference = inspect(bytes);
    const p = { ...emptyProfile(), name: '新名字' };
    for (const n of [1, 2, 3, 4, 5, 7, 8, 11, 13, 19, 31, 257, bytes.length]) {
        const file = segmented(bytes, n);
        const result = await inspectFile(file);
        assert.equal(file.stream().locked, false);
        assert.deepEqual(await result.read(), reference.read());
        assert.deepEqual(Buffer.from(await result.image().arrayBuffer()), plain);
        assert.deepEqual(await result.image(p).arrayBuffer(), await reference.image(p).arrayBuffer());
    }
});

test('streaming rejects truncation, duplicate data, and CRC errors and releases the reader', async () => {
    const broken = Buffer.from(plain);
    broken[41] ^= 1;
    for (const [bytes, reason, size] of [
        [plain.subarray(0, -3), 'badPng', plain.length],
        [broken, 'badCrc'],
        [png([tag('CCV3', v3), tag('ccv3', v3)]), 'duplicate'],
        [Buffer.concat([plain, end]), 'badPng'],
    ]) {
        const source = segmented(bytes, 3, size);
        await assert.rejects(inspectFile(source), { message: reason });
        assert.equal(source.stream().locked, false);
    }
    await assert.rejects(inspectFile({ size: inputLimit+1 }), { message: 'tooLarge' });
    const photo = await inspectFile(new Blob([plain]));
    await assert.rejects(photo.read(), { message:'notCard' });
    assert.deepEqual(Buffer.from(await photo.image().arrayBuffer()), plain);
});

test('large byte streams reuse bounded reads and fetch only the preferred metadata after validation', async () => {
    const selected = tag('ccv3', v3);
    const old = tag('chara', v2);
    const bytes = png([old, chunk('aaAa', Buffer.alloc(9 * 1024 * 1024 + 13, 42)), selected]);
    const raw = new Blob([bytes]);
    let n = 0, total = 0, largest = 0, maxBuffer = 0;
    const requested = [];
    const stream = new ReadableStream({
        type: 'bytes',
        pull(controller) {
            const req = controller.byobRequest;
            assert.ok(req);
            maxBuffer = Math.max(maxBuffer, req.view.buffer.byteLength);
            const length = Math.min(req.view.byteLength, bytes.length-total);
            req.view.set(bytes.subarray(total, total+length));
            req.respond(length);
            n++;
            total += length;
            largest = Math.max(largest,length);
            if (total === bytes.length) controller.close();
        },
    });
    const source = { size: raw.size, stream: () => stream, slice(a, b) {
        requested.push(b-a);
        return raw.slice(a,b);
    }};
    const result = await inspectFile(source);
    assert.ok(n>16 && largest<=512*1024 && maxBuffer<=512*1024);
    assert.equal(stream.locked, false);
    assert.equal(total, raw.size);
    assert.deepEqual(requested, [plain.length-12, 12]);
    assert.deepEqual(await result.read(), card([selected]));
    assert.equal(requested.at(-1), selected.length - 12 - 5);
    assert.deepEqual(Buffer.from(await result.image().arrayBuffer()), plain);
    const damaged = Buffer.from(bytes);
    damaged[7*1024*1024] ^= 4;
    await assert.rejects(inspectFile(new Blob([damaged])), {message:'badCrc'});
});

test('streaming rejects oversized selected text before fetching it again', async () => {
    const payload = Buffer.alloc(8 * 1024 * 1024 + 7, 65);
    payload.write('chara\0');
    const file = new Blob([png([chunk('tEXt', payload)])]);
    const verified = await inspectFile({size:file.size,stream:()=>file.stream(),slice(a,b) {
        assert.ok(b-a <= plain.length);
        return file.slice(a,b);
    }});
    await assert.rejects(verified.read(),{message:'tooMuchText'});
});

test('small cards check CRC and release the decoded bitmap without creating a background worker', async t => {
    const saved = globalThis.createImageBitmap;
    t.after(() => { if (saved) globalThis.createImageBitmap=saved; else delete globalThis.createImageBitmap; });
    let closes=0;
    globalThis.createImageBitmap=async ()=>({width:512,height:512,close(){closes++}});
    const data=png([tag('ccv3',v3)],512);
    const file=new Blob([data]);
    const signal=new AbortController().signal;
    const opened=await work({kind:'open',image:file},signal);
    assert.deepEqual(opened.card,inspect(data).read());
    assert.deepEqual(await opened.png.arrayBuffer(),await inspect(data).image().arrayBuffer());
    assert.equal(closes,1);
    const profile=opened.card.profile;
    // Small-card budget includes imported notes and labels, even with the notes editor collapsed.
    const extra=(profile.notes?.length ?? 0)+(profile.tags?.join('').length ?? 0);
    assert.ok(extra > 0);
    const person={...profile,body:'a'.repeat(16000-extra)};
    const result=await work({kind:'save',person,image:opened.png},signal);
    assert.deepEqual(await result.png.arrayBuffer(),await inspect(data).image(person).arrayBuffer());
    assert.equal(closes,1);
    const corrupted=Buffer.from(data);
    corrupted[43]^=1;
    await assert.rejects(work({kind:'open',image:new Blob([corrupted])},signal),{message:'badCrc'});
    await assert.rejects(work({kind:'open',image:new Blob([plain])},signal),{message:'notCard'});
    assert.equal(closes,1);
});

test('cancelled small reads stop before decoding or release a bitmap already in flight', async t => {
    const saved=globalThis.createImageBitmap;
    t.after(()=>{ if (saved) globalThis.createImageBitmap=saved; else delete globalThis.createImageBitmap; });
    const image=new Blob([png([tag('chara',v2)])]);
    const ctrl=new AbortController();
    const pre=work({kind:'open',image},ctrl.signal);
    ctrl.abort();
    await assert.rejects(pre,{message:'cancel'});
    let closed=false;
    const loading=new AbortController();
    globalThis.createImageBitmap=async()=>{
        loading.abort();
        return {width:32,height:32,close(){ closed=true; }};
    };
    await assert.rejects(work({kind:'open',image},loading.signal),{message:'cancel'});
    assert.equal(closed,true);
});

test('large dimensions, large files, conversions, long text and attached books always use a disposable worker', async t => {
    const original=globalThis.Worker;
    t.after(()=>{ if(original) globalThis.Worker=original; else delete globalThis.Worker; });
    let active=0,starts=0;
    globalThis.Worker=class {
        constructor(url,options) {
            assert.equal(url.pathname.endsWith('/worker.js'),true);
            assert.equal(options.type,'module');
            starts++;
            active++;
        }
        postMessage(message){
            const queued=this.onmessage;
            queueMicrotask(()=>queued({data:{png:message.image}}));
        }
        terminate(){active--}
    };
    const small=new Blob([plain]);
    const person={...emptyProfile(),name:'普通人设'};
    const thick=new Blob([png([chunk('aaAa',Buffer.alloc(65536))])]);
    const oriented=new Blob([png([chunk('eXIf',Buffer.from('49492a0008000000010012010300010000000600000000000000','hex'))])]);
    const profiled=new Blob([png([chunk('iCCP',Buffer.from('profile\0\0')),tag('chara',v2)])]);
    const wide=new Blob([png([tag('chara',v2)],513)]);
    assert.ok(wide.size < 65536);
    const jobs=[
        {kind:'photo',image:small},
        {kind:'open',image:wide},
        {kind:'open',image:thick},
        {kind:'open',image:oriented},
        {kind:'open',image:profiled},
        {kind:'save',image:oriented,person},
        {kind:'save',image:oriented,person,fullResolution:true},
        {kind:'save',image:small,person:{...person,body:'a'.repeat(16001)}},
        {kind:'save',image:small,person,book:normalizeBook(lore,'Book')},
    ];
    for(const job of jobs){
        const result=await work(job,new AbortController().signal);
        assert.equal(result.png,job.image);
        assert.equal(active,0);
    }
    assert.equal(starts,jobs.length);
    // Full-resolution hand-picked PNGs without orientation metadata still use the small-image path.
    await work({kind:'save',image:small,person,fullResolution:true},new AbortController().signal);
    assert.equal(starts,jobs.length);
    const ctrl=new AbortController();
    const future=work({kind:'open',image:thick},ctrl.signal);
    ctrl.abort();
    await assert.rejects(future,{message:'cancel'});
    await Promise.resolve();
    assert.equal(active,0);
});

test('a small portrait or compact export sheds the backing storage of a large streamed Blob', async t => {
    const prior = globalThis.createImageBitmap;
    t.after(() => { if (prior) globalThis.createImageBitmap=prior; else delete globalThis.createImageBitmap; });
    globalThis.createImageBitmap=async()=>({width:4,height:4,close(){}});
    const input = png([chunk('aaAa',Buffer.alloc(8*1024*1024)),tag('ccv3',v3)]);
    const person={...emptyProfile(), name:'名字'};
    for(const source of [new Blob([input]),new File([input],'large.png')]) {
        const doc=await inspectFile(source);
        const original=doc.image(), exported=doc.image(person);
        const chunks={...doc, image:()=>original, save:()=>({png:exported})};
        const opened=await finishPng({kind:'open',image:source},chunks,true);
        const saved=await finishPng({kind:'save',person,image:source},chunks,true);
        assert.notEqual(opened.png,original);
        assert.notEqual(saved.png,exported);
        assert.deepEqual(Buffer.from(await opened.png.arrayBuffer()),plain);
        assert.deepEqual(await saved.png.arrayBuffer(),await exported.arrayBuffer());
        assert.equal(opened.card.format,'V3');
        assert.equal(saved.png.type,'image/png');
        const big=source.slice(0, 4*1024*1024);
        const result=await finishPng({kind:'save',person,image:source},{...chunks,save:()=>({png:big})},true);
        assert.equal(result.png,big);
    }
});

test('only exact 2x, 4x and 8x PNG reductions use a decoder hint on both readers', async () => {
    // Test the verified header only. Browser checks use complete matching pixel data.
    for (const [w,h,k] of [[512,512,0],[2048,1536,2],[4096,3072,4],[2048,8192,8],[2048,1535,0],
        [4000,3000,0],[3072,3072,0],[1632,2048,2],[4096,2049,0],[1024,1024,0],[12288,128,0]]) {
        const data=Buffer.from(header.subarray(8,-4));
        data.writeUInt32BE(w);data.writeUInt32BE(h,4);
        const img=Buffer.concat([signature,chunk('IHDR',data),pixels,end]);
        const hint=k?{resizeWidth:w/k,resizeHeight:h/k,resizeQuality:'low'}:undefined;
        assert.deepEqual(inspect(img).resize,hint);
        assert.deepEqual((await inspectFile(segmented(img,5))).resize,hint);
    }
});

test('resize hints never return an unscaled original, even when ignored or unsupported', async t => {
    const oldBitmap=globalThis.createImageBitmap,oldCanvas=globalThis.OffscreenCanvas;
    t.after(()=>{
        if(oldBitmap)globalThis.createImageBitmap=oldBitmap;else delete globalThis.createImageBitmap;
        if(oldCanvas)globalThis.OffscreenCanvas=oldCanvas;else delete globalThis.OffscreenCanvas;
    });
    const original=new Blob([plain]),encoded=new Blob(['scaled']);
    const resize={resizeWidth:1024,resizeHeight:768,resizeQuality:'low'};
    for(const mode of ['works','ignored','unsupported','invalid']){
        let attempts=0,closed=0,drawn=0;
        globalThis.createImageBitmap=async(blob,options)=>{
            attempts++;
            if(mode==='invalid')throw Error('invalid image');
            if(options&&mode==='unsupported')throw new TypeError('resize unsupported');
            return {width:mode==='works'?1024:2048,height:mode==='works'?768:1536,close(){closed++}};
        };
        globalThis.OffscreenCanvas=class {
            constructor(w,h){this.width=w;this.height=h}
            getContext(){return {drawImage:(bm,x,y,w,h)=>{drawn++;assert.deepEqual([x,y,w,h],[0,0,1024,768])}}}
            async convertToBlob(){assert.equal(closed,1);return encoded}
        };
        const run=compact(original,true,resize);
        if(mode==='invalid'){
            await assert.rejects(run,{message:'badPng'});
            assert.deepEqual([attempts,closed,drawn],[1,0,0]);
        }else{
            assert.equal(await run,encoded);
            assert.deepEqual([attempts,closed,drawn],[mode==='unsupported'?2:1,1,1]);
        }
    }
});

test('dual-format host exports keep the mirrored description and large world book readable', async () => {
    const description = '星'.repeat(250000), content = 'a'.repeat(5000000);
    const book = { name:'Big', entries:[{ keys:['door'], content, enabled:true }] };
    const data = { name:'Cloud', description, character_book:book };
    const preferred = tag('ccv3', { ...v3, description, data });
    assert.ok(preferred.length > 8 * 1024 * 1024);
    assert.throws(() => card([preferred]), /tooMuchText/);
    const bytes = png([tag('chara', { ...v2, description, data }), preferred]);
    const verify = imported => {
        assert.equal(imported.profile.body, description);
        assert.equal(imported.book.entries[0].content, content);
    };
    verify(inspect(bytes).read());
    verify(await (await inspectFile(new Blob([bytes]))).read());
});

test('the paired text limit is checked before a streamed block is loaded', async () => {
    const encoded = Buffer.alloc(12 * 1024 * 1024 + 6, 65);
    encoded.write('ccv3\0');
    const file = new Blob([png([tag('chara', v2), chunk('tEXt', encoded)])]);
    const parsed = await inspectFile({size:file.size, stream:()=>file.stream(), slice(start, end) {
        assert.ok(end - start <= plain.length, 'only pixel data may be sliced');
        return file.slice(start, end);
    }});
    await assert.rejects(parsed.read(), {message:'tooMuchText'});
});
