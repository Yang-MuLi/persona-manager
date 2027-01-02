import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { chunk, png, tag } from './fixtures.mjs';
import { v2 } from './demo.mjs';
import { emptyProfile, forCharacter } from '../dist/profile.js';
import { inputLimit, inspectFile, inspectPng } from '../dist/png.js';
import { work } from '../dist/jobs.js';
import { chooseCrop } from '../dist/crop.js';
import '../dist/worker.js';

const person = { ...emptyProfile(), name: 'Local' };

// The bitmap mock simulates an EXIF-rotated JPEG. Source dimensions are 1600 × 900.
const jpeg = new Blob([Uint8Array.of(255, 216, 255, 192, 0, 8, 8, 3, 132, 6, 64, 1)], { type: 'image/png' });
const webp = new Blob([Buffer.from('RIFF\x16\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0\x3f\x06\0\x83\x03\0', 'binary')]);
const plain = new Blob([png()]);
const square = { x: 1, y: 1, size: 3 };

function replace(t, name, value) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
    });
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

// Use the actual worker entry point so these assertions also run against the compressed release.
function harness(t, width, height, failure) {
    const calls = [], paints = [];
    let closed = 0, result;
    replace(t, 'postMessage', output => { result = output; });
    replace(t, 'createImageBitmap', async (image, options) => {
        calls.push({ image, options });
        return { width, height, close() { closed++; } };
    });
    replace(t, 'OffscreenCanvas', class {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext(kind, options) {
            assert.equal(kind, '2d');
            assert.equal(options?.colorSpace, 'srgb');
            if (failure === 'context') return null;
            const canvas = this, clips = [];
            return {
                filter: 'none', beginPath() {}, rect(...args) { clips.push(args); },
                clip() { assert.equal(clips.length, 2); },
                drawImage(bitmap, ...args) {
                    assert.equal(closed, calls.length - 1);
                    paints.push(bitmap === canvas ? { args, self: true, filter: this.filter, clips }
                        : { args, quality: this.imageSmoothingQuality });
                },
            };
        }
        async convertToBlob(options) {
            assert.equal(closed, calls.length);
            assert.ok(options.type === 'image/png' || options.type === 'image/webp');
            if (failure === 'oversize') return { size: inputLimit + 1 };
            if (options.type === 'image/webp') {
                return new Blob([Buffer.from('RIFF\x12\0\0\0WEBPVP8 \x06\0\0\0thumb!', 'binary')], { type: 'image/webp' });
            }
            const header = Buffer.alloc(13);
            header.writeUInt32BE(this.width);
            header.writeUInt32BE(this.height, 4);
            header.set([8, 2], 8);
            return new Blob([
                png().subarray(0, 8), chunk('IHDR', header),
                chunk('IDAT', deflateSync(Buffer.alloc((this.width * 3 + 1) * this.height))),
                chunk('IEND', Buffer.alloc(0)),
            ], { type: 'image/png' });
        }
    });
    async function send(job) {
        result = undefined;
        await globalThis.onmessage({ data: job });
        assert.ok(result);
        assert.equal(closed, calls.length);
        return result;
    }
    return { send, calls, paints };
}

test('preparation returns oriented source dimensions, an uncropped preview, a 420px webp thumb and the real image format', async t => {
    const { send, calls, paints } = harness(t, 900, 1600);
    for (const [image, format] of [[jpeg, 'jpg'], [webp, 'webp'], [plain, 'png']]) {
        const output = await send({ kind: 'prepare', image });
        assert.equal(output.error, undefined);
        assert.deepEqual([output.width, output.height, output.format], [900, 1600, format]);
        assert.equal(output.png.type, 'image/png');
        assert.equal(output.thumb?.type, 'image/webp');
        assert.equal(calls.at(-1).image, image);
        assert.deepEqual(calls.at(-1).options, { imageOrientation: 'from-image' });
        assert.deepEqual(paints.slice(-2), [
            { args: [0, 0, 576, 1024], quality: 'high' },
            { args: [0, 0, 236, 420], quality: 'high' },
        ]);
    }
});

test('crop samples the original oriented pixels once and never enlarges a small region', async t => {
    const { send, calls, paints } = harness(t, 900, 1600);
    const crop = { x: 200, y: 900, size: 700 };
    const output = await send({ kind: 'crop', image: jpeg, crop });
    assert.equal(output.png.type, 'image/png');
    assert.equal(calls[0].image, jpeg);
    assert.equal(calls[0].options.imageOrientation, 'from-image');
    assert.deepEqual(paints[0], { args: [200, 900, 700, 700, 0, 0, 512, 512], quality: 'high' });
    await send({ kind: 'crop', image: jpeg, crop: square });
    assert.deepEqual(paints[1].args, [1, 1, 3, 3, 0, 0, 3, 3]);
});

test('native avatar uses only the selected square for the soft bars in tall avatar themes', async t => {
    const { send, paints } = harness(t, 900, 1600);
    for (const [size, side, pad] of [[700, 512, 128], [127, 127, 32], [1, 1, 1]]) {
        const crop = { x: 40, y: 60, size };
        const output = await send({ kind: 'crop', image: jpeg, crop, nativeFrame: true });
        const header = new DataView(await output.png.arrayBuffer());
        assert.deepEqual([header.getUint32(16), header.getUint32(20)], [side, side + pad * 2]);
        const blur = Math.max(1, Math.ceil(side / 20)), bleed = 3 * blur;
        assert.deepEqual(paints.splice(0), [
            { args: [40, 60, size, size, 0, pad, side, side], quality: size > side ? 'high' : undefined },
            { args: [0, pad, side, side, -bleed, -bleed, side + 2 * bleed, side + 2 * (pad + bleed)],
                self: true, filter: 'blur(' + blur + 'px)', clips: [[0, 0, side, pad], [0, pad + side, side, pad]] },
        ]);
    }
});

test('invalid rectangles are rejected instead of padding or clipping the avatar', async t => {
    const { send, paints } = harness(t, 4, 4);
    for (const crop of [undefined, null, {}, { x: '0', y: 0, size: 1 },
        ...[{x:-1}, {x:2}, {x:0.5}, {y:-1}, {y:2}, {y:NaN}, {size:0}, {size:-1}, {size:2.5}, {size:Infinity}]
            .map(patch => ({ ...square, ...patch }))]) {
        assert.deepEqual(await send({ kind: 'crop', image: plain, crop }), { error: 'dimensions' });
    }
    assert.equal(paints.length, 0);
});

test('a restored cover can retain a 1–31 px frame at the bottom-right edge through Apply, resize and Cancel', async t => {
    const nodes = [];
    class Element extends EventTarget {
        constructor(tag) {
            super();
            this.tag = tag;
            this.dataset = {};
            this.style = { setProperty() {} };
            nodes.push(this);
        }
        append() {}
        focus() {}
        setAttribute() {}
        showModal() { this.open = true; }
        close(value = '') {
            this.returnValue = value;
            this.open = false;
            this.dispatchEvent(new Event('close'));
        }
    }
    replace(t, 'document', { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) });
    const app = { abort: new AbortController(), tr: key => key, popup: () => new Element('dialog') };
    const image = { url: 'blob:preview', width: 1024, height: 512 };
    for (const size of [1, 16, 24, 31, 32, 48]) {
        const initial = { x: image.width - size, y: image.height - size, size };
        for (const step of ['apply', 'resize', 'cancel']) {
            nodes.length = 0;
            const pending = chooseCrop(app, image, initial);
            const slider = nodes.find(n => n.type === 'range');
            assert.equal(Number(slider.min), Math.min(size, 32));
            assert.equal(Number(slider.value), size);
            nodes.find(n => n.tag === 'img').onload();
            if (step === 'resize') {
                const surface = nodes.find(n => n.className === 'pmx-crop-surface');
                for (const key of ['+', '-']) surface.onkeydown({ key, preventDefault() {} });
            }
            nodes.find(n => n.title === (step === 'cancel' ? 'cancel' : 'cropUse')).onclick();
            assert.deepEqual(await pending, step === 'cancel' ? null : initial);
        }
    }
    nodes.length = 0;
    const fresh = chooseCrop(app, image);
    assert.equal(nodes.find(n => n.type === 'range').min, '32');
    app.abort.abort();
    assert.equal(await fresh, null);
});

test('manual PNGs discard embedded data and respect CRC before decoding, while card import bypasses crop', async t => {
    const { send, calls, paints } = harness(t, 4, 4);
    const bytes = png([tag('chara', v2), chunk('iTXt', Buffer.from('private'))]);
    const image = new Blob([bytes]);
    const output = await send({ kind: 'prepare', image });
    assert.equal(output.card, undefined);
    assert.deepEqual(paints[0].args, [0, 0, 4, 4]);
    const clean = inspectPng(await output.png.arrayBuffer());
    assert.throws(() => clean.read(), { message: 'notCard' });
    assert.deepEqual(await clean.image().arrayBuffer(), await output.png.arrayBuffer());
    const opened = await send({ kind: 'open', image });
    assert.equal(opened.card.format, 'V2');
    assert.deepEqual(await opened.png.arrayBuffer(), await plain.arrayBuffer());
    assert.equal(paints.length, 1);
    bytes[45] ^= 1;
    for (const kind of ['prepare', 'crop']) {
        assert.deepEqual(await send({ kind, image: new Blob([bytes]), crop: square }), {error: 'badCrc'});
        assert.deepEqual(await send({ kind, image: new Blob(['not an image']), crop: square }), {error: 'photoType'});
    }
    assert.equal(calls.length, 2);
});

test('backup import rebuilds the saved avatar from clean original pixels with no editing step', async t => {
    const { send, paints } = harness(t, 4, 4);
    const frame = { width: 4, height: 4, crop: square };
    const person = { ...emptyProfile(), name: 'Image' };
    const saved = await send({ kind: 'save', image: plain, person, archive: { frame }, fullResolution: true });
    const { artwork, card, png: avatar } = await send({ kind: 'open', image: saved.png });
    assert.deepEqual(card.backupFrame, frame);
    assert.deepEqual(artwork.crop, square);
    assert.equal(artwork.width, 4);
    assert.deepEqual(await artwork.image.arrayBuffer(), await plain.arrayBuffer());
    assert.deepEqual(await artwork.preview.arrayBuffer(), await plain.arrayBuffer());
    assert.deepEqual(paints[0].args, [1, 1, 3, 3, 0, 1, 3, 3]);
    const dims = new DataView(await avatar.arrayBuffer());
    assert.deepEqual([dims.getUint32(16), dims.getUint32(20)], [3, 5]);
});

test('a resized card ignores stale framing and an ordinary export carries no private frame', async t => {
    const { send, paints } = harness(t, 4, 4);
    const person = { ...emptyProfile(), name: 'Image' };
    const frame = { width: 5, height: 4, crop: square };
    const stale = forCharacter(person, undefined, frame);
    const imported = await send({ kind: 'open', image: new Blob([png([tag('chara', stale)])]) });
    assert.equal(imported.artwork, undefined);
    assert.equal(imported.card.backupFrame, undefined);
    assert.equal(paints.length, 0);
    const normal = await send({ kind: 'save', image: plain, person, fullResolution: true });
    assert.equal(normal.crc32, undefined);
    assert.equal(inspectPng(await normal.png.arrayBuffer()).read().backupFrame, undefined);
    const mismatched = await send({ kind: 'save', image: plain, person, archive: { frame } });
    assert.deepEqual(mismatched, { error: 'artMissing' });
});

test('full-resolution export retains original PNG pixels and uses oriented JPG/WebP dimensions', async t => {
    const { send, calls, paints } = harness(t, 900, 1600);
    const saved = await send({ kind: 'save', image: plain, person, fullResolution: true });
    assert.deepEqual(await inspectPng(await saved.png.arrayBuffer()).image().arrayBuffer(), await plain.arrayBuffer());
    assert.equal(calls.length, 0);
    for (const image of [jpeg, webp]) {
        const out = await send({ kind: 'save', image, person, fullResolution: true });
        assert.deepEqual(paints.at(-1).args, [0, 0, 900, 1600]);
        const bytes = await out.png.arrayBuffer();
        const header = new DataView(bytes);
        assert.deepEqual([header.getUint32(16), header.getUint32(20)], [900, 1600]);
        assert.equal(inspectPng(bytes).read().profile.name, person.name);
    }
    await send({ kind: 'save', image: jpeg, person });
    assert.deepEqual(paints.at(-1).args, [0, 0, 576, 1024]);
});

function orientedPng(orientation, data = v2, w = 4, h = 8, extra = []) {
    const base = png(), header = Buffer.from(base.subarray(16, 29));
    header.writeUInt32BE(w);
    header.writeUInt32BE(h, 4);
    const exif = Buffer.from(orientation === 6 ? '4d4d002a00000008000101120003000000010006000000000000' :
        '49492a0008000000010012010300010000000000000000000000', 'hex');
    if (orientation !== 6) exif.writeUInt16LE(orientation, 18);
    const rgb = Buffer.alloc((w * 3 + 1) * h);
    rgb[1] = 255;
    return Buffer.concat([base.subarray(0, 8), chunk('IHDR', header), chunk('eXIf', exif),
        ...extra, chunk('IDAT', deflateSync(rgb)), chunk('iTXt', Buffer.from('PRIVATE')), tag('chara', data), base.subarray(-12)]);
}

for (const orientation of [2, 3, 4, 5, 6, 7, 8]) {
    test('PNG imports, portraits and exports apply EXIF orientation ' + orientation + ' before stripping metadata', async t => {
        const width = orientation >= 5 ? 8 : 4, height = orientation >= 5 ? 4 : 8;
        const { send, calls, paints } = harness(t, width, height);
        const bytes = orientedPng(orientation);
        const image = new Blob([bytes]);
        const frame = { width, height, crop: square };
        const jobs = [
            { kind: 'open' }, { kind: 'photo' }, { kind: 'save', person }, { kind: 'save', person, archive: {} },
            { kind: 'save', person, fullResolution: true }, { kind: 'save', person, fullResolution: true, archive: { frame } },
        ];
        for (const job of jobs) {
            const output = await send({ ...job, image });
            assert.equal(output.error, undefined);
            assert.equal(output.card?.format, job.kind === 'open' ? 'V2' : undefined);
            assert.equal(calls.at(-1)?.image, image);
            assert.equal(calls.at(-1)?.options.imageOrientation, 'from-image');
            assert.deepEqual(paints.at(-1)?.args, [0, 0, width, height]);
            const buffer = await output.png.arrayBuffer();
            const view = new DataView(buffer);
            assert.deepEqual([view.getUint32(16), view.getUint32(20)], [width, height]);
            assert.equal(Buffer.from(buffer).includes('eXIf'), false);
            assert.equal(Buffer.from(buffer).includes('PRIVATE'), false);
            assert.equal(output.crc32, job.archive ? crc32(new Uint8Array(buffer)) : undefined);
            if (job.kind === 'save') {
                const card = inspectPng(buffer).read();
                assert.deepEqual(card.backupFrame, job.archive?.frame);
                assert.equal(card.profile.name, person.name);
            } else assert.throws(() => inspectPng(buffer).read(), { message: 'notCard' });
        }
        assert.deepEqual(Buffer.from(await image.arrayBuffer()), orientedPng(orientation));
        bytes[41] ^= 1;
        for (const job of jobs) assert.deepEqual(await send({ ...job, image: new Blob([bytes]) }), { error: 'badCrc' });
        assert.equal(calls.length, jobs.length);
    });
}

test('EXIF backup coordinates use the oriented axes, including the right edge beyond the encoded width', async t => {
    const { send, calls, paints } = harness(t, 8, 4);
    const frame = { width: 8, height: 4, crop: { x: 5, y: 1, size: 3 } };
    const open = frame => send({ kind: 'open', image: new Blob([orientedPng(6, forCharacter(person, undefined, frame))]) });
    const restored = await open(frame);
    assert.equal(restored.error, undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(restored.card.backupFrame, frame);
    assert.deepEqual(restored.artwork.crop, frame.crop);
    assert.deepEqual(paints[0].args, [5, 1, 3, 3, 0, 1, 3, 3]);
    for (const image of [restored.artwork.image, restored.artwork.preview, restored.png]) {
        const bytes = Buffer.from(await image.arrayBuffer());
        const width = image === restored.png ? 3 : 8, height = image === restored.png ? 5 : 4;
        assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [width, height]);
        assert.ok(!bytes.includes('eXIf') && !bytes.includes('PRIVATE') && !bytes.includes('chara'));
    }
    const stale = await open({ width: 4, height: 8, crop: { x: 1, y: 5, size: 3 } });
    assert.equal(stale.error, undefined);
    assert.equal(stale.artwork, undefined);
    assert.equal(stale.card.backupFrame, undefined);
    assert.deepEqual(paints.at(-1).args, [0, 0, 8, 4]);
    assert.equal(calls.length, 2);
});

test('streamed EXIF cards skip raw-axis resize hints and still cap the oriented long edge at 1024', async t => {
    const { send, calls, paints } = harness(t, 1536, 2048);
    const bytes = orientedPng(6, v2, 2048, 1536, [chunk('aaAa', Buffer.alloc(8 * 1024 * 1024))]);
    const image = new Blob([bytes]);
    const opened = await send({ kind: 'open', image });
    assert.equal(opened.card.format, 'V2');
    assert.deepEqual(calls[0].options, { imageOrientation: 'from-image' });
    assert.deepEqual(paints[0].args, [0, 0, 768, 1024]);
    const result = Buffer.from(await opened.png.arrayBuffer());
    assert.deepEqual([result.readUInt32BE(16), result.readUInt32BE(20)], [768, 1024]);
    assert.ok(!result.includes('eXIf') && !result.includes('aaAa'));
});

test('ICC and custom gAMA portraits render through sRGB before the host discards colour metadata', async t => {
    const { send, calls, paints } = harness(t, 4, 4);
    const original = png([], 4, () => [32, 67, 103]);
    // The worker hands this profile to the browser unchanged. Pixel conversion is covered by the browser test.
    const profile = chunk('iCCP', Buffer.concat([Buffer.from('RGB\0\0'), deflateSync(Buffer.from('test profile'))]));
    const gamma = chunk('gAMA', Buffer.of(0, 1, 134, 160));
    const make = (block, data = v2) => new Blob([original.subarray(0, 33), block, original.subarray(33, -12),
        chunk('iTXt', Buffer.from('PRIVATE')), tag('chara', data), original.subarray(-12)]);
    const image = make(profile);
    for (const kind of ['open', 'photo']) {
        const output = await send({ kind, image });
        assert.equal(output.error, undefined);
        assert.equal(output.card?.format, kind === 'open' ? 'V2' : undefined);
        const decoded = Buffer.from(await calls.at(-1).image.arrayBuffer());
        assert.ok(decoded.includes(profile) && !decoded.includes('PRIVATE') && !decoded.includes('chara'));
        assert.notEqual(calls.at(-1).options?.colorSpaceConversion, 'none');
        assert.deepEqual(paints.at(-1).args, [0, 0, 4, 4]);
        const pixels = Buffer.from(await output.png.arrayBuffer());
        assert.ok(!pixels.includes('iCCP') && !pixels.includes('PRIVATE') && !pixels.includes('chara'));
    }
    const frame = { width: 4, height: 4, crop: square };
    const saved = await send({ kind: 'save', image, person, archive: { frame }, fullResolution: true });
    assert.equal(saved.crc32, crc32(new Uint8Array(await saved.png.arrayBuffer())));
    assert.equal(calls.length, 2);
    const restored = await send({ kind: 'open', image: saved.png });
    assert.deepEqual(restored.artwork.crop, square);
    assert.equal(inspectPng(await restored.artwork.image.arrayBuffer()).hasIcc, true);
    assert.equal(inspectPng(await restored.png.arrayBuffer()).hasIcc, false);
    assert.deepEqual(paints[2].args, [1, 1, 3, 3, 0, 1, 3, 3]);
    const linear = make(gamma), before = paints.length;
    assert.equal(inspectPng(await linear.arrayBuffer()).needsSrgb, true);
    assert.equal((await inspectFile(linear)).needsSrgb, true);
    for (const kind of ['open', 'photo']) {
        const converted = await send({ kind, image: linear });
        assert.equal(converted.error, undefined);
        assert.ok(Buffer.from(await calls.at(-1).image.arrayBuffer()).includes(gamma));
        assert.ok(!Buffer.from(await converted.png.arrayBuffer()).includes('gAMA'));
    }
    assert.equal(paints.length, before + 2);
    const archived = await send({ kind: 'save', image: linear, person, archive: { frame }, fullResolution: true });
    assert.equal(archived.crc32, crc32(new Uint8Array(await archived.png.arrayBuffer())));
    assert.ok(Buffer.from(await archived.png.arrayBuffer()).includes(gamma));
    const standard = chunk('gAMA', Buffer.of(0, 0, 177, 143));
    for (const block of [standard, Buffer.concat([gamma, chunk('sRGB', Buffer.of(0))])]) {
        const input = make(block);
        assert.equal((await inspectFile(input)).needsSrgb, false);
        const normal = await send({ kind: 'open', image: input });
        assert.equal(paints.length, before + 2);
        assert.deepEqual(Buffer.from(await normal.png.arrayBuffer()), Buffer.concat([original.subarray(0, 33), block, original.subarray(33)]));
    }
});

test('a small custom-gamma card bypasses the main-thread fast path only when opening', async t => {
    const base = png([tag('chara', v2)]);
    const image = new Blob([base.subarray(0, 33), chunk('gAMA', Buffer.of(0, 1, 134, 160)), base.subarray(33)]);
    const sent = [];
    replace(t, 'Worker', class {
        postMessage(job) {
            sent.push(job.kind);
            queueMicrotask(() => this.onmessage({ data: { png: job.image } }));
        }
        terminate() {}
    });
    const signal = new AbortController().signal;
    await work({ kind: 'open', image }, signal);
    const result = await work({ kind: 'save', image, person }, signal);
    assert.deepEqual(sent, ['open']);
    assert.equal(inspectPng(await result.png.arrayBuffer()).needsSrgb, true);
});

test('an oriented ICC source is color-converted once and never reuses the original ICC on new pixels', async t => {
    const { send, calls, paints } = harness(t, 1600, 900);
    const frame = { width: 1600, height: 900, crop: { x: 1088, y: 100, size: 512 } };
    const profile = chunk('iCCP', Buffer.concat([Buffer.from('RGB\0\0'), deflateSync(Buffer.from('test profile'))]));
    const image = new Blob([orientedPng(6, forCharacter(person, undefined, frame), 900, 1600, [profile])]);
    const restored = await send({ kind: 'open', image });
    assert.equal(restored.error, undefined);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].image, image);
    assert.equal(calls[0].options.imageOrientation, 'from-image');
    assert.notEqual(calls[0].options.colorSpaceConversion, 'none');
    assert.deepEqual(paints[0].args, [1088, 100, 512, 512, 0, 128, 512, 512]);
    const saved = await send({ kind: 'save', image, person, fullResolution: true, archive: { frame } });
    assert.equal(saved.crc32, crc32(new Uint8Array(await saved.png.arrayBuffer())));
    assert.deepEqual(inspectPng(await saved.png.arrayBuffer()).read().backupFrame, frame);
    for (const [file, width, height] of [[restored.artwork.image, 1600, 900], [restored.artwork.preview, 1024, 576],
        [restored.png, 512, 768], [saved.png, 1600, 900]]) {
        const bytes = Buffer.from(await file.arrayBuffer());
        assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [width, height]);
        assert.ok(!bytes.includes('eXIf') && !bytes.includes(profile) && !bytes.includes('PRIVATE'));
    }
    const invalid = { width: 900, height: 1600, crop: square };
    const bad = await send({ kind: 'save', image, person, fullResolution: true, archive: { frame: invalid } });
    assert.deepEqual(bad, { error: 'artMissing' });
});

test('invalid decoded dimensions, missing canvas and oversized PNG output release the bitmap', async t => {
    for (const [width, height, failure, error] of [
        [5001, 4000, null, 'dimensions'], [40, 20, 'context', 'badPng'], [40, 20, 'oversize', 'tooLarge'],
    ]) {
        const { send, calls } = harness(t, width, height, failure);
        assert.deepEqual(await send({ kind: 'save', image: webp, person, fullResolution: true }), {error});
        assert.equal(calls.length, 1);
    }
});

test('lengthy notes or labels send even a tiny portrait export to a temporary worker', async t => {
    let count = 0;
    replace(t, 'Worker', class {
        postMessage(job) { queueMicrotask(() => this.onmessage({ data: { png: job.image } })); }
        terminate() { count++; }
    });
    for (const extra of [{ notes: 'N'.repeat(16001) }, { body: 'B'.repeat(15999), tags: ['123'] }]) {
        const person = { ...emptyProfile(), name: 'A', ...extra };
        await work({ kind: 'save', image: plain, person }, new AbortController().signal);
    }
    assert.equal(count, 2);
});

test('small manual images still go through a disposable, cancellable worker', async t => {
    const kinds = [];
    let ended = 0;
    replace(t, 'Worker', class {
        postMessage(job) {
            kinds.push(job.kind);
            if (kinds.length <= 2) queueMicrotask(() => this.onmessage({ data: { png: job.image } }));
        }
        terminate() { ended++; }
    });
    for (const kind of ['prepare', 'crop']) {
        const result = await work({ kind, image: plain, crop: square }, new AbortController().signal);
        assert.equal(result.png, plain);
    }
    const controller = new AbortController();
    const pending = work({ kind: 'crop', image: plain, crop: square }, controller.signal);
    controller.abort();
    await assert.rejects(pending, { message: 'cancel' });
    assert.deepEqual(kinds, ['prepare', 'crop', 'crop']);
    assert.equal(ended, 3);
});
