import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import { chunk, exact, png, tag } from './fixtures.mjs';
import { native, v2 } from './demo.mjs';
import { buildBackup } from '../dist/backup.js';
import { inspectPng } from '../dist/png.js';
import { emptyProfile, extract, forCharacter, selectText } from '../dist/profile.js';
import '../dist/worker.js';

const art = { key: 'ab'.repeat(16), format: 'png', width: 4, height: 4, scaled: false, crop: { x: 1, y: 0, size: 3 } };
const full = '/user/images/Persona-Manager/' + art.key + '.png';
const cover = full.replace('.png', '-cover.png');
const avatar = name => '/User%20Avatars/' + name;
const picture = png([tag('ccv3', v2)]);
const frame = { width: 4, height: 4, crop: art.crop };

function replace(t, key, value) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => {
        if (original) Object.defineProperty(globalThis, key, original);
        else delete globalThis[key];
    });
}

function setup(t, personas = { 'a.png': '海盐', 'b.png': '海盐', 'c.png': 'Other' }) {
    const controller = new AbortController(), events = new EventEmitter();
    const state = {
        started: 0, ended: 0, jobs: 0, calls: [], reads: [], progress: [],
        photos: new Map([[full, picture], [avatar('c.png'), png()]]),
    };
    const shared = { lorebook: '图书室', description: '{{user}} 认识 {{char}}', title: '一', depth: 99, role: 1, position: 4 };
    const refs = { 'a.png': art, 'b.png': { ...art, crop: { x: 0, y: 1, size: 2 } } };
    const host = {
        powerUserSettings: {
            personas, persona_descriptions: { 'a.png': shared, 'b.png': { ...shared, title: '二' } },
        },
        extensionSettings: { personaManager: { illustrations: refs, favorites: ['c.png'], perPage: 1 } },
        eventTypes: { WORLDINFO_UPDATED: 'changed' }, eventSource: events,
        getWorldInfoNames: () => ['图书室'],
        loadWorldInfo: async name => { state.reads.push(name); return native; },
    };
    replace(t, 'window', { SillyTavern: { getContext: () => host } });
    replace(t, 'fetch', async (url, options) => {
        state.calls.push(url);
        assert.equal(options.mode, 'same-origin');
        assert.equal(options.redirect, 'error');
        assert.equal(options.method, undefined);
        const bytes = state.photos.get(url);
        if (!bytes) return new Response(null, { status: 404 });
        return new Response(bytes, { headers: { 'Content-Length': String(bytes.length), 'Content-Type': 'image/png' } });
    });
    // Dispatch to the actual worker module, including when the packaging tests use its minified build.
    let active;
    replace(t, 'postMessage', data => active?.onmessage?.({ data }));
    replace(t, 'Worker', class {
        constructor() {
            if (state.unavailable) throw new Error('No worker');
            state.started++;
        }
        postMessage(data) {
            active = this;
            state.jobs++;
            if (state.intercept?.(data, this)) return;
            void globalThis.onmessage({ data });
        }
        terminate() { state.ended++; if (active === this) active = undefined; }
    });
    t.after(() => {
        assert.equal(events.listenerCount('changed'), 0);
        assert.equal(state.started, state.ended);
    });
    const run = () => buildBackup(controller.signal, (...args) => state.progress.push(args));
    return { host, state, refs, events, run, controller };
}

async function read(blob) {
    assert.equal(blob.type, 'application/zip');
    const zip = Buffer.from(await blob.arrayBuffer()), entries = [];
    let p = 0;
    while (zip.readUInt32LE(p) === 0x04034b50) {
        const start = p + 30, end = start + zip.readUInt16LE(p + 26);
        const name = zip.toString('utf8', start, end);
        const bytes = zip.subarray(end, end + zip.readUInt32LE(p + 18));
        assert.equal(crc32(bytes), zip.readUInt32LE(p + 14));
        const card = inspectPng(exact(bytes)).read();
        entries.push({ name, card, bytes });
        p = end + bytes.length;
    }
    assert.equal(zip.readUInt32LE(p), 0x02014b50);
    assert.equal(zip.readUInt16LE(zip.length - 12), entries.length);
    return entries;
}

test('backup includes every saved persona, reuses reads, and keeps same-name cards independent', async t => {
    const { run, state, host } = setup(t);
    const before = structuredClone([host.powerUserSettings, host.extensionSettings]);
    const { blob, issues, total, count } = await run();
    assert.deepEqual([total, count, issues], [3, 3, []]);
    assert.deepEqual(state.progress, [[1, 3, '海盐'], [2, 3, '海盐'], [3, 3, 'Other']]);
    assert.deepEqual(state.calls, [full, avatar('c.png')]);
    assert.deepEqual(state.reads, ['图书室']);
    assert.deepEqual([state.started, state.ended, state.jobs], [1, 1, 3]);
    const entries = await read(blob);
    assert.deepEqual(entries.map(e => e.name), ['海盐.png', '海盐 (2).png', 'Other.png']);
    assert.deepEqual(entries.map(e => e.card.profile.title), ['一', '二', '']);
    assert.deepEqual(entries[0].card.backupFrame, frame);
    assert.equal(entries[1].card.backupFrame.crop.size, 2);
    assert.equal(entries[2].card.backupFrame, undefined);
    for (const { card } of entries.slice(0, 2)) {
        assert.equal(card.format, 'V2');
        assert.equal(selectText(card, false, true), '{{user}} 认识 {{char}}');
        assert.equal(card.book.entries[0].content, native.entries[4].content);
        assert.equal(card.book.name, '图书室');
        assert.deepEqual([card.profile.position, card.profile.depth, card.profile.role], [4, 99, 1]);
    }
    assert.deepEqual([host.powerUserSettings, host.extensionSettings], before);
});

test('ZIP metadata follows the persona, never the shared portrait, and remains separate from text and title', async t => {
    const { run, host } = setup(t);
    const first = { notes: '  Private {{user}}\r\n{{char}}  ', tags: ['A, B', '旅人', '{{char}}'] };
    const second = { tags: ['夜航'] };
    host.extensionSettings.personaManager.cardInfo = { 'a.png': first, 'b.png': second };
    const before = structuredClone(host.extensionSettings);
    const { blob, issues } = await run();
    assert.deepEqual(issues, []);
    const [a, b, c] = (await read(blob)).map(entry => entry.card);
    assert.equal(a.profile.title, '一');
    assert.equal(a.profile.notes, first.notes);
    assert.deepEqual(a.profile.tags, first.tags);
    assert.deepEqual(a.backupFrame, frame);
    assert.equal(a.book.name, '图书室');
    assert.equal(b.profile.title, '二');
    assert.equal(b.profile.notes, undefined);
    assert.deepEqual(b.profile.tags, second.tags);
    assert.equal(c.profile.tags, undefined);
    assert.equal(c.profile.notes, undefined);
    for (const card of [a, b]) assert.equal(selectText(card, false, true), '{{user}} 认识 {{char}}');
    assert.deepEqual(host.extensionSettings, before);
});

test('absent book, missing original, and skipped personas are all surfaced before download', async t => {
    const { host, state, run } = setup(t);
    state.photos.delete(full);
    state.photos.set(avatar('a.png'), png());
    host.getWorldInfoNames = () => [];
    const { blob, issues, count, total } = await run();
    assert.deepEqual([count, total], [2, 3]);
    assert.deepEqual(issues.map(e => [e.index, e.code]), [[1, 'backupNoBook'], [1, 'backupNoArt'], [2, 'backupSkipped']]);
    const [first, second] = await read(blob);
    assert.equal(first.card.book, undefined);
    assert.equal(first.card.backupFrame, undefined);
    assert.equal(second.name, 'Other.png');
    assert.equal(state.reads.length, 0);
});

test('malformed or mismatched art falls back safely and never reads an injected path', async t => {
    const { refs, state, run } = setup(t);
    refs['a.png'] = { ...art, key: '../../other' };
    refs['b.png'] = { ...art, height: 9 };
    state.photos.set(avatar('a.png'), png());
    state.photos.set(avatar('b.png'), png());
    const { blob, issues } = await run();
    assert.deepEqual(issues.map(row => row.code), ['backupNoArt', 'backupNoArt']);
    assert.ok((await read(blob)).every(e => !e.card.backupFrame));
    assert.deepEqual(state.calls, [avatar('a.png'), full, avatar('b.png'), avatar('c.png')]);
    assert.equal(state.started, 2);
});

test('a reduced cover preserves the same framing in its new coordinates', async t => {
    const { refs, state, run } = setup(t, { 'a.png': '一' });
    refs['a.png'] = { ...art, scaled: true, width: 2048, height: 2048, crop: { x: 1501, y: 1501, size: 547 } };
    state.photos.set(full, Buffer.from([0, 0, 42]));
    state.photos.set(cover, png([], 1024));
    const { blob, issues } = await run();
    assert.deepEqual(state.calls, [full, cover]);
    assert.deepEqual(issues.map(row => row.code), ['backupReduced']);
    const result = (await read(blob))[0].card;
    assert.deepEqual(result.backupFrame, { width: 1024, height: 1024, crop: { x: 750, y: 750, size: 274 } });
    assert.ok(result.book);
});

test('an oversized embedded book can be omitted without sacrificing the original or its framing', async t => {
    const { host, run } = setup(t, { 'a.png': '一' });
    host.loadWorldInfo = async () => ({ entries: [{ content: '大'.repeat(2100000), keys: [] }] });
    const { blob, issues } = await run();
    assert.deepEqual(issues.map(row => row.code), ['backupNoBook']);
    const [entry] = await read(blob);
    assert.equal(entry.card.book, undefined);
    assert.deepEqual(entry.card.backupFrame, frame);
});

test('a completely unreadable collection cannot yield an empty ZIP', async t => {
    const { run } = setup(t, { 'gone.png': 'Gone' });
    const { count, issues, blob } = await run();
    assert.deepEqual([count, blob, issues[0].code, issues[0].reason.message], [0, null, 'backupSkipped', 'photoFail']);
});
test('an empty collection does no I/O and starts no worker', async t => {
    const { run, state } = setup(t, {});
    await assert.rejects(run(), { message: 'emptyBackup' });
    assert.deepEqual([state.started, state.calls.length], [0, 0]);
});
test('cancellation interrupts an in-flight worker without starting the next card', async t => {
    const { run, controller, state } = setup(t);
    state.intercept = () => { queueMicrotask(() => controller.abort()); return true; };
    await assert.rejects(run(), { message: 'cancel' });
    assert.equal(state.started, 1);
    assert.equal(state.progress.length, 1);
    await assert.rejects(run(), { message: 'cancel' });
});
test('an update to an included book invalidates the snapshot even if the last card is unrelated', async t => {
    const { run, events, state } = setup(t);
    state.intercept = () => { events.emit('changed', state.jobs === 3 ? '图书室' : 'Unrelated'); };
    await assert.rejects(run(), { message: 'backupChanged' });
    assert.equal(state.jobs, 3);
});
test('unlinking an earlier book while preparing a later card cancels the archive', async t => {
    const { run, host, state } = setup(t);
    state.intercept = () => {
        if (state.jobs === 3) host.powerUserSettings.persona_descriptions['a.png'].lorebook = '';
    };
    await assert.rejects(run(), { message: 'backupChanged' });
});
test('a terminated worker cannot post an old result into the next job', async t => {
    const { run, state } = setup(t);
    let stale;
    state.intercept = (_, worker) => {
        if (state.jobs === 1) {
            stale = worker.onmessage;
            queueMicrotask(() => stale({ data: { error: 'badPng' } }));
            return true;
        }
        stale({ data: { error: 'workerFail' } });
    };
    const { blob, issues } = await run();
    assert.deepEqual(issues.map(e => [e.index, e.code]), [[1, 'backupSkipped']]);
    assert.equal((await read(blob))[0].card.profile.title, '二');
    assert.equal(state.started, 2);
});
test('worker startup failure is reported, without offering an empty backup', async t => {
    const { run, state } = setup(t);
    state.unavailable = true;
    await assert.rejects(run(), { message: 'workerFail' });
});
test('the worker verifies a streamed PNG just once and does not read back the resulting ZIP entry', async t => {
    // Uncompressed deflate yields a valid >8 MiB IDAT without a large test fixture on disk.
    const size = 1680, plain = png(), header = Buffer.from(plain.subarray(16, 29));
    header.writeUInt32BE(size);
    header.writeUInt32BE(size, 4);
    const data = deflateSync(Buffer.alloc((size * 3 + 1) * size), { level: 0 });
    const image = new Blob([plain.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', data),
        tag('chara', v2), plain.subarray(-12)]);
    assert.ok(image.size > 8 * 1024 * 1024);
    const streams = t.mock.method(Blob.prototype, 'stream');
    let result;
    replace(t, 'postMessage', output => { result = output; });
    const person = { ...emptyProfile(), name: 'Portrait' };
    const framing = { width: size, height: size, crop: art.crop };
    await globalThis.onmessage({ data: { kind: 'save', image, person, archive: { frame: framing } } });
    assert.equal(result.error, undefined);
    assert.equal(streams.mock.callCount(), 1);
    assert.equal(streams.mock.calls[0].this, image);
    assert.equal(result.crc32, crc32(Buffer.from(await result.png.arrayBuffer())));
});

test('ZIP checksums and frame dimensions use the converted PNG for JPEG and WebP sources', async t => {
    // Simulate the decoder returning an oriented 4x4 image. The source header has a different width.
    const jpeg = Uint8Array.of(255, 216, 255, 192, 0, 8, 8, 0, 4, 0, 5, 1);
    const webp = Buffer.from('RIFF\x16\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0\x04\0\0\x03\0\0', 'binary');
    const person = { ...emptyProfile(), name: 'Saved' };
    let result;
    replace(t, 'postMessage', output => { result = output; });
    replace(t, 'createImageBitmap', async () => ({ width: 4, height: 4, close() {} }));
    replace(t, 'OffscreenCanvas', class {
        getContext() { return { drawImage() {} }; }
        async convertToBlob() { return new Blob([png()]); }
    });
    for (const source of [jpeg, webp]) {
        const job = { kind: 'save', image: new Blob([source]), person, fullResolution: true };
        await globalThis.onmessage({ data: { ...job, archive: { frame } } });
        assert.equal(result.error, undefined);
        const bytes = await result.png.arrayBuffer();
        assert.equal(result.crc32, crc32(new Uint8Array(bytes)));
        assert.deepEqual(inspectPng(bytes).read().backupFrame, frame);
        await globalThis.onmessage({ data: { ...job, archive: { frame: { ...frame, width: 5 } } } });
        assert.deepEqual(result, { error: 'artMissing' });
    }
});
test('external cards cannot smuggle invalid rectangles or storage paths into a profile', () => {
    const profile = { ...emptyProfile(), name: 'A' };
    assert.equal(extract(forCharacter(profile)).backupFrame, undefined);
    const unsafe = { ...frame, key: 'local-key', url: '/secret', crop: { ...art.crop, script: 'x' } };
    assert.deepEqual(extract(forCharacter(profile, undefined, unsafe)).backupFrame, frame);
    const card = forCharacter(profile);
    const meta = card.data.extensions.personaManager;
    for (const crop of [{ x: -1, y: 0, size: 1 }, { x: 0, y: 0, size: 5 }, { x: 1.3, y: 1, size: 2 }, {}, null]) {
        meta.backupFrame = { ...frame, crop };
        assert.equal(extract(card).backupFrame, undefined);
    }
    meta.backupFrame = frame;
    meta.version = 2;
    assert.equal(extract(card).backupFrame, undefined);
});
