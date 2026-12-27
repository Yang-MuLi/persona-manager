import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { chunk, png, tag } from './fixtures.mjs';
import { v2 } from './demo.mjs';
import { emptyProfile, forCharacter } from '../dist/profile.js';
import { inputLimit, inspectPng } from '../dist/png.js';
import { work } from '../dist/jobs.js';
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
        getContext() {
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
            assert.equal(options.type, 'image/png');
            if (failure === 'oversize') return { size: inputLimit + 1 };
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

test('preparation returns oriented source dimensions, an uncropped preview and the real image format', async t => {
    const { send, calls, paints } = harness(t, 900, 1600);
    for (const [image, format] of [[jpeg, 'jpg'], [webp, 'webp'], [plain, 'png']]) {
        const output = await send({ kind: 'prepare', image });
        assert.equal(output.error, undefined);
        assert.deepEqual([output.width, output.height, output.format], [900, 1600, format]);
        assert.equal(output.png.type, 'image/png');
        assert.equal(calls.at(-1).image, image);
        assert.deepEqual(calls.at(-1).options, { imageOrientation: 'from-image' });
        assert.deepEqual(paints.at(-1), { args: [0, 0, 576, 1024], quality: 'high' });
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

for (const orientation of [3, 6]) {
    test('manual PNG export applies EXIF orientation ' + orientation + ' without copying the EXIF block', async t => {
        const width = orientation === 6 ? 8 : 4, height = orientation === 6 ? 4 : 8;
        const { send, calls, paints } = harness(t, width, height);
        const base = png(), header = Buffer.from(base.subarray(16, 29));
        header.writeUInt32BE(8, 4); // The source is always 4x8.
        const exif = Buffer.from('49492a0008000000010012010300010000000000000000000000', 'hex');
        exif.writeUInt16LE(orientation, 18);
        const rgb = Buffer.alloc(13 * 8);
        rgb[1] = 255;
        const bytes = Buffer.concat([base.subarray(0, 8), chunk('IHDR', header), chunk('eXIf', exif),
            chunk('IDAT', deflateSync(rgb)), tag('chara', v2), base.subarray(-12)]);
        const image = new Blob([bytes]);
        const job = { kind: 'save', image, person, fullResolution: true };
        const frame = { width, height, crop: square };
        for (const archive of [undefined, { frame }]) {
            const output = await send({ ...job, archive });
            assert.equal(output.error, undefined);
            assert.equal(calls.at(-1)?.image, image);
            assert.equal(calls.at(-1)?.options.imageOrientation, 'from-image');
            assert.deepEqual(paints.at(-1)?.args, [0, 0, width, height]);
            const buffer = await output.png.arrayBuffer();
            const view = new DataView(buffer);
            assert.deepEqual([view.getUint32(16), view.getUint32(20)], [width, height]);
            assert.equal(Buffer.from(buffer).includes('eXIf'), false);
            assert.equal(output.crc32, archive ? crc32(new Uint8Array(buffer)) : undefined);
            assert.deepEqual(inspectPng(buffer).read().backupFrame, archive?.frame);
        }
        // Ordinary card images do not use the manual illustration path.
        const ordinary = await send({ kind: 'save', image, person });
        assert.equal(ordinary.error, undefined);
        assert.equal(new DataView(await ordinary.png.arrayBuffer()).getUint32(16), 4);
        bytes[41] ^= 1;
        assert.deepEqual(await send({ ...job, image: new Blob([bytes]) }), { error: 'badCrc' });
        assert.equal(calls.length, 2);
    });
}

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
