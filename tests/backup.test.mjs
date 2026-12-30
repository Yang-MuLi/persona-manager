import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { resolveObjectURL } from 'node:buffer';
import { chunk, exact, png, tag } from './fixtures.mjs';
import { native, v2 } from './demo.mjs';
import { buildBackup, downloadBackup } from '../dist/backup.js';
import { imageBatch } from '../dist/jobs.js';
import { normalizeBook } from '../dist/lore.js';
import { inputLimit, inspectPng } from '../dist/png.js';
import { emptyProfile, extract, forCharacter, selectText } from '../dist/profile.js';
import '../dist/worker.js';

const art = { key: 'ab'.repeat(16), format: 'png', width: 4, height: 4, scaled: false, crop: { x: 1, y: 0, size: 3 } };
const full = '/user/images/Persona-Manager/' + art.key + '.png';
const cover = full.replace('.png', '-cover.png');
const avatar = name => '/User%20Avatars/' + name;
const picture = png([tag('ccv3', v2)]);
const frame = { width: 4, height: 4, crop: art.crop };

function solidPng(width, height, level = 6) {
    const base = png(), header = Buffer.from(base.subarray(16, 29));
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    const pixels = deflateSync(Buffer.alloc((width * 3 + 1) * height), { level });
    return Buffer.concat([base.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', pixels), base.subarray(-12)]);
}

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
        headers: new Map(), heads: [], checks: [],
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
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        loadWorldInfo: async name => { state.reads.push(name); return native; },
    };
    replace(t, 'window', { SillyTavern: { getContext: () => host } });
    replace(t, 'fetch', async (url, options) => {
        assert.equal(options.mode, 'same-origin');
        assert.equal(options.redirect, 'error');
        assert.equal(options.cache, 'no-store');
        if (url === '/api/worldinfo/get') {
            assert.equal(options.method, 'POST');
            assert.deepEqual(options.headers, host.getRequestHeaders());
            assert.ok(options.signal instanceof AbortSignal);
            const { name } = JSON.parse(options.body);
            assert.deepEqual(JSON.parse(options.body), { name });
            return Response.json(await host.loadWorldInfo(name));
        }
        if (options.method === 'HEAD') {
            state.heads.push(url);
            if (state.head) return state.head(url, options.signal);
            return new Response(null, { headers: state.headers.get(url), status: state.photos.has(url) ? 200 : 404 });
        }
        state.calls.push(url);
        assert.equal(options.method, undefined);
        const bytes = state.photos.get(url);
        if (!bytes) return new Response(null, { status: 404 });
        return new Response(bytes, { headers: { 'Content-Length': String(bytes.length), 'Content-Type': 'image/png', ...state.headers.get(url) } });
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
        assert.deepEqual(events.eventNames(), []);
        assert.equal(state.started, state.ended);
    });
    const run = () => buildBackup(controller.signal, (...args) => state.progress.push(args), (...args) => state.checks.push(args));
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

test('unverified legacy stock data stays out of ZIP pixels, text and framing and triggers a partial warning', async t => {
    const id = 'user-default.png';
    const { host, state, run } = setup(t, { [id]: '兔子' });
    host.powerUserSettings.persona_descriptions = { [id]: { description: 'current' } };
    host.extensionSettings.personaManager = {
        cardInfo: { [id]: { notes: 'private', tags: ['old'] } }, illustrations: { [id]: art }, favorites: [id],
    };
    state.photos.set(avatar(id), png());
    const result = await run();
    assert.deepEqual(result.issues.map(row => [row.code, row.name]), [['backupUnlinked', id]]);
    assert.deepEqual(state.calls, [avatar(id)]);
    assert.equal(result.count, 1);
    const [{ card }] = await read(result.blob);
    assert.equal(card.profile.body, 'current');
    assert.equal(card.profile.notes, undefined);
    assert.equal(card.profile.tags, undefined);
    assert.equal(card.backupFrame, undefined);
    assert.deepEqual(host.extensionSettings.personaManager.unlinked[id][0].illustration, art);
    assert.deepEqual((await reviewBackup(t)).rows, [id + ' · backupUnlinked']);
});

test('one card overlaps its two reads and waits for the book before encoding', async t => {
    const { host, state, run } = setup(t);
    const gate = Promise.withResolvers();
    const load = host.loadWorldInfo;
    host.loadWorldInfo = async name => { await gate.promise; return load(name); };
    const backup = run();
    await new Promise(resolve => setImmediate(resolve));
    const inFlight = { calls: [...state.calls], started: state.started, progress: state.progress.length };
    gate.resolve();
    const { blob, count } = await backup;
    assert.deepEqual(inFlight, { calls: [full], started: 0, progress: 1 });
    assert.equal(count, 3);
    assert.deepEqual(state.reads, ['图书室']);
    assert.deepEqual((await read(blob)).map(({ card }) => card.book?.name), ['图书室', '图书室', undefined]);
});

function sharedBooks(t, order = 'ABA') {
    const ids = [...order].map((_, i) => String.fromCharCode(97 + i) + '.png');
    const lab = setup(t, Object.fromEntries(ids.map((id, i) => [id, '卡' + (i + 1)])));
    const { host, state } = lab;
    for (const [i, id] of ids.entries()) {
        host.powerUserSettings.persona_descriptions[id] = { lorebook: order[i] === '-' ? '' : order[i] };
        state.photos.set(avatar(id), png());
    }
    host.getWorldInfoNames = () => ['A', 'B', 'C'];
    host.loadWorldInfo = async name => {
        state.reads.push(name);
        const content = name === 'A' ? state.content ?? '旧版' : name;
        return { entries: { 0: { uid: 0, key: ['海风'], content, automationId: String(state.reads.length) } } };
    };
    return lab;
}

test('a batch transfers one immutable book per adjacent run and preserves every card and macro', async t => {
    const { host, state, run } = sharedBooks(t, 'AAABBA-A');
    const sent = [];
    host.loadWorldInfo = async name => {
        state.reads.push(name);
        return { entries: { 0: { uid: 0, key: ['{{user}}', name], keysecondary: ['{{ CHAR }}'], content: name + ' {{user}} 见 {{char}}' } } };
    };
    state.intercept = data => {
        sent.push([data.book?.name, data.reuseBook]);
        if (state.jobs === 1) {
            const entry = data.book.entries[0];
            assert.throws(() => { entry.content = 'changed'; }, TypeError);
            assert.throws(() => { entry.keys[0] = 'changed'; }, TypeError);
            assert.throws(() => { entry.extensions.depth = 99; }, TypeError);
        }
        void globalThis.onmessage({ data: structuredClone(data) });
        return true;
    };
    const result = await run();
    assert.deepEqual(result.issues, []);
    assert.deepEqual(state.reads, ['A', 'B', 'A']);
    assert.deepEqual(sent, [
        ['A', undefined], [undefined, 'A'], [undefined, 'A'], ['B', undefined],
        [undefined, 'B'], ['A', undefined], [undefined, undefined], ['A', undefined],
    ]);
    const cards = await read(result.blob);
    assert.equal(cards.length, 8);
    for (const [i, { card }] of cards.entries()) {
        const name = 'AAABBA-A'[i];
        assert.equal(card.profile.name, '卡' + (i + 1));
        if (name === '-') { assert.equal(card.book, undefined); continue; }
        assert.equal(card.book.name, name);
        assert.equal(card.book.entries[0].content, name + ' {{char}} 见 {{user}}');
        assert.deepEqual(card.book.entries[0].keys, ['{{char}}', name]);
        assert.deepEqual(card.book.entries[0].secondary_keys, ['{{ user }}']);
    }
});

test('a fresh object with the same book name replaces the worker copy and closing the batch clears it', async t => {
    const { state, controller } = setup(t);
    const batch = imageBatch();
    const person = { ...emptyProfile(), name: '甲' };
    const image = new Blob([png()]);
    const book = text => normalizeBook({ entries: [{ keys: ['风'], content: text + ' {{user}}' }] }, '同名');
    const first = book('甲'), second = book('乙');
    const sent = [];
    state.intercept = data => {
        sent.push(data.book?.entries[0].content ?? data.reuseBook);
        void globalThis.onmessage({ data: structuredClone(data) });
        return true;
    };
    async function save(book) {
        const result = await batch.save({ kind: 'save', image, person, book, archive: {} }, controller.signal, false, true);
        return inspectPng(await result.png.arrayBuffer()).read().book.entries[0].content;
    }
    try {
        assert.equal(await save(first), '甲 {{char}}');
        assert.equal(await save(second), '乙 {{char}}');
        assert.equal(await save(second), '乙 {{char}}');
        batch.close();
        assert.equal(await save(second), '乙 {{char}}');
        assert.equal(second.entries[0].content, '乙 {{user}}');
        assert.deepEqual(sent, ['甲 {{user}}', '乙 {{user}}', '同名', '乙 {{user}}']);
        assert.equal(state.started, 2);
    } finally { batch.close(); }
});

test('a failed shared-book job starts its replacement worker with a complete book', async t => {
    const { state, run } = sharedBooks(t, 'AAA');
    const sent = [];
    state.intercept = (data, worker) => {
        sent.push(data.book?.name ?? data.reuseBook);
        if (state.jobs === 2) {
            assert.equal(data.reuseBook, 'A');
            queueMicrotask(() => worker.onmessage({ data: { error: 'tooMuchText' } }));
            return true;
        }
        if (state.jobs === 4) assert.equal(data.book?.name, 'A');
        void globalThis.onmessage({ data: structuredClone(data) });
        return true;
    };
    const result = await run();
    assert.deepEqual(result.issues.map(row => [row.index, row.code]), [[2, 'backupNoBook']]);
    assert.deepEqual(sent, ['A', 'A', undefined, 'A']);
    assert.deepEqual(state.reads, ['A']);
    assert.deepEqual((await read(result.blob)).map(e => e.card.book?.name), ['A', undefined, 'A']);
    assert.equal(state.started, 2);
});

test('missing or mismatched worker book state never silently drops a requested book', async t => {
    const { state, run } = sharedBooks(t, 'AA');
    state.intercept = data => {
        const message = structuredClone(data);
        if (state.jobs === 2) message.reuseBook = 'B';
        void globalThis.onmessage({ data: message });
        return true;
    };
    await assert.rejects(run(), { message: 'workerFail' });
    state.intercept = data => {
        const message = structuredClone(data);
        delete message.book;
        message.reuseBook = 'A';
        void globalThis.onmessage({ data: message });
        return true;
    };
    await assert.rejects(run(), { message: 'workerFail' });
});

test('a silent change on rereading a book stops the ZIP, and retry starts with a fresh digest', async t => {
    const { run, state } = sharedBooks(t, 'AABAC');
    state.intercept = () => { if (state.jobs === 1) state.content = '新版'; };
    await assert.rejects(run(), { message: 'backupChanged' });
    assert.deepEqual(state.reads, ['A', 'B', 'A']);
    assert.equal(state.jobs, 3);
    const { blob, issues } = await run();
    assert.deepEqual(issues, []);
    assert.deepEqual((await read(blob)).map(e => e.card.book.entries[0].content), ['新版', '新版', 'B', '新版', 'C']);
});

test('HTTP hosts can compare only the nonconsecutive shared book using the built-in SHA-256 library', async t => {
    const { run, state } = sharedBooks(t, 'AA-ABBAC');
    const hashed = [];
    replace(t, 'crypto', {});
    window.SillyTavern.libs = { sha256(text) {
        hashed.push(JSON.parse(text).name);
        return createHash('sha256').update(text).digest('hex');
    } };
    const { count, issues } = await run();
    assert.deepEqual([count, issues], [8, []]);
    assert.deepEqual(state.reads, ['A', 'B', 'A', 'C']);
    assert.deepEqual(hashed, ['A', 'A']);
});

test('missing repeated book remains a partial backup, and unavailable digests never allow mixed copies', async t => {
    const { host, run } = sharedBooks(t);
    replace(t, 'crypto', {});
    await assert.rejects(run(), { message: 'backupBookCheckFailed' });
    const original = host.loadWorldInfo;
    let seen = false;
    host.loadWorldInfo = name => {
        if (name === 'A') {
            if (seen) throw new Error('deleted');
            seen = true;
        }
        return original(name);
    };
    const { blob, issues } = await run();
    assert.deepEqual(issues.map(x => [x.index, x.code, x.filename]), [[3, 'backupNoBook', '卡3.png']]);
    assert.deepEqual((await read(blob)).map(e => e.card.book?.name), ['A', 'B', undefined]);
});

test('cancelling during a shared book digest prevents encoding or reading the next card', async t => {
    const { run, state, controller } = sharedBooks(t);
    replace(t, 'crypto', { subtle: { async digest() { controller.abort(); return new ArrayBuffer(32); } } });
    await assert.rejects(run(), { message: 'cancel' });
    assert.deepEqual(state.reads, ['A']);
    assert.equal(state.jobs, 0);
});

test('a missing image cancels its pending book read before advancing to the next card', async t => {
    const { run, state } = setup(t, { 'a.png': '甲', 'c.png': '乙' });
    state.photos.delete(full);
    const normal = fetch;
    let reading;
    replace(t, 'fetch', (url, options) => {
        if (url === '/api/worldinfo/get') {
            reading = options.signal;
            return new Promise((_, reject) => {
                reading.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
                setImmediate(() => { if (!reading.aborted) reject(new Error('still running')); });
            });
        }
        if (url === avatar('c.png')) assert.ok(reading.aborted);
        return normal(url, options);
    });
    const { count, issues } = await run();
    assert.equal(count, 1);
    assert.deepEqual(issues.map(x => x.code), ['backupSkipped']);
    assert.equal(reading.aborted, true);
});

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

async function reviewBackup(t) {
    const rows = [], buttons = [], downloads = [];
    const createElement = tag => {
        const node = {
            setAttribute() {}, append() {}, before() {}, remove() {},
            click() { downloads.push({ name: this.download, blob: resolveObjectURL(this.href) }); },
        };
        if (tag === 'li') rows.push(node);
        if (tag === 'button') buttons.push(node);
        return node;
    };
    replace(t, 'document', { createElement, createElementNS: (_, tag) => createElement(tag) });
    window.setTimeout = fn => fn();
    const dialog = Object.assign(new EventTarget(), {
        append() {}, showModal() { this.open = true; }, close() { this.open = false; this.dispatchEvent(new Event('close')); },
    });
    await downloadBackup({
        abort: new AbortController(), popup: () => dialog, tr: key => key,
        words: { readable: error => error.message }, note() {},
    });
    return { rows: rows.map(row => row.textContent), buttons, downloads, dialog };
}

test('the partial-download dialog identifies the same card as the gallery and waits for consent', async t => {
    const { host } = setup(t, { 'c.png': 'User', 'a.png': '幽香', 'b.png': '幽香', 'gone.png': '路人' });
    const desc = host.powerUserSettings.persona_descriptions;
    desc['a.png'] = { title: '春日', lorebook: '群山' };
    desc['b.png'] = { title: '冬日', lorebook: '图书室' };
    const { rows, buttons, downloads, dialog } = await reviewBackup(t);
    assert.deepEqual(rows, [
        'backupIndex 2 · 幽香 · #1 · title 春日 · book 群山 · backupFile 幽香.png · backupNoBook',
        'backupIndex 4 · 路人 · backupSkipped photoFail',
    ]);
    assert.equal(dialog.open, true);
    assert.equal(downloads.length, 0);
    buttons.find(node => node.title === 'backupAvailable').onclick();
    assert.equal(dialog.open, false);
    assert.equal(downloads.length, 1);
    assert.match(downloads[0].name, /-partial\.zip$/);
    assert.deepEqual((await read(downloads[0].blob)).map(({ card }) => [card.profile.title, card.book?.name]),
        [['', undefined], ['春日', undefined], ['冬日', '图书室']]);
});

test('warnings distinguish a title from a separator in the name and report the assigned ZIP filename', async t => {
    const { host, state } = setup(t, { 'a.png': '海棠 · 春日', 'b.png': '海棠', 'c.png': '海棠 (2)', 'd.png': '海棠' });
    state.photos.delete(full);
    for (const id of ['a.png', 'b.png', 'd.png']) state.photos.set(avatar(id), png());
    host.powerUserSettings.persona_descriptions = {
        'a.png': {}, 'b.png': { title: '春日' }, 'd.png': { lorebook: '失踪' },
    };
    const { rows } = await reviewBackup(t);
    assert.deepEqual(rows, [
        'backupIndex 1 · 海棠 · 春日 · backupFile 海棠 · 春日.png · backupNoArt',
        'backupIndex 2 · 海棠 · #1 · title 春日 · backupFile 海棠.png · backupNoArt',
        'backupIndex 4 · 海棠 · #2 · book 失踪 · backupFile 海棠 (3).png · backupNoBook',
    ]);
});

test('a skipped same-name card keeps its original gallery number even across NFC and case variants', async t => {
    const { run } = setup(t, { 'c.png': 'User', 'x.png': ' CAFÉ ', 'b.png': 'cafe\u0301', 'y.png': 'Café' });
    const { issues, count } = await run();
    assert.equal(count, 2);
    assert.deepEqual(issues.map(row => [row.index, row.number, row.code]),
        [[2, '#1', 'backupSkipped'], [4, '#3', 'backupSkipped']]);
});

test('full-width and non-breaking spaces between dots survive in the PNG identity', async t => {
    const names = ['.　.', '.\u00a0.', '. .'];
    const { run } = setup(t, { 'a.png': names[0], 'b.png': names[1], 'c.png': names[2] });
    const { issues, blob } = await run();
    assert.deepEqual(issues, []);
    const entries = await read(blob);
    assert.deepEqual(entries.map(e => e.name), ['Persona Manager.png', 'Persona Manager (2).png', 'Persona Manager (3).png']);
    assert.deepEqual(entries.map(e => e.card.profile.name), names);
});

test('a cached original belongs to one exact file, including its format', async t => {
    const { run, refs, state } = setup(t, { 'a.png': '风', 'b.png': '雪' });
    refs['b.png'] = { ...art, format: 'jpg' };
    state.photos.set(avatar('b.png'), png());
    const { issues, blob } = await run();
    assert.deepEqual(state.calls, [full, full.replace('.png', '.jpg'), avatar('b.png')]);
    assert.deepEqual(issues.map(x => x.code), ['backupNoArt']);
    assert.equal((await read(blob))[1].card.backupFrame, undefined);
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

test('one more CJK character past the combined 32 MiB limit omits only the book, retaining avatar checks and metadata', async t => {
    const { host, state, refs, run } = setup(t, { 'a.png': '叶青' });
    delete refs['a.png'];
    const extras = { notes: '应保留的注释', tags: ['春日'] };
    host.extensionSettings.personaManager.cardInfo = { 'a.png': extras };
    let content = '花';
    host.loadWorldInfo = async () => ({ entries: [{ uid: 0, key: ['花园'], content }] });
    const url = avatar('a.png'), small = png();
    state.photos.set(url, small);
    const [base] = await read((await run()).blob);
    assert.equal(base.card.book.entries[0].content, content);
    const image = solidPng(3340, 3340, 0);
    state.photos.set(url, image);
    state.headers.set(url, { ETag: '"avatar"' });
    const space = inputLimit - image.length - (base.bytes.length - small.length);
    assert.ok(space > 0);
    // Each UTF-8 花 adds three bytes of JSON, exactly four bytes in the Base64 packet.
    content += '花'.repeat(Math.floor(space / 4));
    const fit = await run();
    assert.deepEqual(fit.issues, []);
    const length = Buffer.from(await fit.blob.slice(18, 22).arrayBuffer()).readUInt32LE();
    assert.ok(length <= inputLimit && length + 4 > inputLimit);
    content += '花';
    const partial = await run();
    assert.equal(partial.count, 1);
    assert.deepEqual(partial.issues.map(i => i.code), ['backupNoBook']);
    const [entry] = await read(partial.blob);
    assert.equal(entry.card.book, undefined);
    assert.deepEqual(entry.card.profile, base.card.profile);
    assert.equal(entry.card.profile.notes, extras.notes);
    assert.deepEqual(entry.card.profile.tags, extras.tags);
    assert.ok(entry.bytes.subarray(0, image.length - 12).equals(image.subarray(0, -12)));
    assert.deepEqual(state.heads, [url, url]);
    assert.deepEqual(state.calls, [url, url, url]);
});

for (const available of [true, false]) test('a PNG encoding exception backs up the ' + (available ? 'cover' : 'avatar') + ' and proceeds to the next card', async t => {
    const { refs, state, run } = setup(t, { 'a.png': '甲', 'c.png': '乙' });
    const jpg = full.replace('.png', '.jpg');
    refs['a.png'] = { ...art, format: 'jpg', scaled: true, width: 1536, height: 768, crop: { x: 192, y: 96, size: 240 } };
    state.photos.set(jpg, Uint8Array.of(255, 216, 255, 192, 0, 8, 8, 3, 0, 6, 0, 1));
    if (available) state.photos.set(cover, solidPng(1024, 512));
    state.photos.set(avatar('a.png'), solidPng(240, 360));
    state.headers.set(avatar('a.png'), { ETag: '"fallback"' });
    let closed = 0, encoded = 0;
    replace(t, 'createImageBitmap', async () => ({ width: 1536, height: 768, close() { closed++; } }));
    replace(t, 'OffscreenCanvas', class {
        getContext() { return { drawImage() {} }; }
        async convertToBlob() { encoded++; throw new DOMException('PNG encoding failed', 'EncodingError'); }
    });
    const { blob, issues, count } = await run();
    assert.equal(count, 2);
    assert.deepEqual([closed, encoded], [1, 1]);
    assert.deepEqual(state.calls, [jpg, cover, ...(available ? [] : [avatar('a.png')]), avatar('c.png')]);
    assert.deepEqual(state.heads, available ? [] : [avatar('a.png')]);
    assert.deepEqual(issues.map(i => i.code), [available ? 'backupReduced' : 'backupNoArt']);
    const [first, second] = await read(blob);
    assert.deepEqual(first.card.backupFrame, available ? { width: 1024, height: 512, crop: { x: 128, y: 64, size: 160 } } : undefined);
    assert.deepEqual([first.card.profile.name, second.card.profile.name], ['甲', '乙']);
    assert.ok(first.card.book);
    assert.deepEqual([first.bytes.readUInt32BE(16), first.bytes.readUInt32BE(20)], available ? [1024, 512] : [240, 360]);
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
test('replacing a persona under the same avatar ID during progress never mixes old text and new pixels', async t => {
    const id = 'd.png';
    const { run, host, state, controller } = setup(t, { 'c.png': 'User', [id]: '夏风' });
    const { personas, persona_descriptions } = host.powerUserSettings;
    persona_descriptions[id] = { title: '夏装', description: '夏日的风' };
    const info = host.extensionSettings.personaManager.cardInfo = { [id]: { notes: '清凉', tags: ['夏天'] } };
    state.photos.set(avatar(id), png());
    await assert.rejects(buildBackup(controller.signal, index => {
        if (index !== 2) return;
        personas[id] = '冬雪';
        persona_descriptions[id] = { title: '冬装', description: '冬季下雪', lorebook: '图书室' };
        info[id] = { notes: '暖炉', tags: ['冬天'] };
        state.photos.set(avatar(id), png([], 4, () => [255, 255, 255]));
    }), { message: 'backupChanged' });
    assert.deepEqual(state.calls, [avatar('c.png')]);
    const { blob, issues } = await run();
    assert.deepEqual(issues, []);
    const { card } = (await read(blob))[1];
    assert.deepEqual([card.profile.name, card.profile.body, card.profile.notes, card.profile.tags, card.book.name],
        ['冬雪', '冬季下雪', '暖炉', ['冬天'], '图书室']);
});
test('a silent edit during encoding stops the backup before reading another card', async t => {
    const { run, state, host } = setup(t);
    state.intercept = () => { host.powerUserSettings.persona_descriptions['a.png'].description = '刚更新'; };
    await assert.rejects(run(), { message: 'backupChanged' });
    assert.equal(state.jobs, 1);
});
for (const [field, change] of [
    ['notes', ({ info }) => { info.notes = '新注释'; }],
    ['tags', ({ info }) => { info.tags[0] = '新标签'; }],
    ['placement', ({ desc }) => { desc.role = 2; }],
    ['new book', ({ desc }) => { desc.lorebook = '图书室'; }],
    ['in-place crop', ({ refs }) => { refs['a.png'].crop.x = 0; }],
    ['replaced artwork map', ({ prefs }) => { prefs.illustrations = {}; }],
    ['deletion', ({ host }) => { delete host.powerUserSettings.personas['a.png']; }],
]) {
    test('the final check catches changes to an earlier unbound card without rereading pictures: ' + field, async t => {
        const { run, state, host, refs } = setup(t, { 'a.png': '春', 'c.png': '秋' });
        const desc = host.powerUserSettings.persona_descriptions['a.png'];
        desc.lorebook = '';
        refs['a.png'] = structuredClone(art);
        const prefs = host.extensionSettings.personaManager;
        const info = { notes: '注释', tags: ['天气'] };
        prefs.cardInfo = { 'a.png': info };
        state.intercept = () => { if (state.jobs === 2) change({ host, refs, desc, prefs, info }); };
        await assert.rejects(run(), { message: 'backupChanged' });
        assert.deepEqual(state.calls, [full, avatar('c.png')]);
    });
}
test('native avatar updates and ID reuse invalidate the backup, unrelated events and favorites do not', async t => {
    const { run, state, events, host } = setup(t, { 'c.png': 'User' });
    Object.assign(host.eventTypes, { PERSONA_UPDATED: 'edit', PERSONA_CREATED: 'create', PERSONA_DELETED: 'delete' });
    for (const [event, payload] of [['edit', 'c.png'], ['create', { avatarId: 'c.png' }], ['delete', { avatarId: 'c.png' }]]) {
        state.intercept = () => { events.emit(event, payload); };
        await assert.rejects(run(), { message: 'backupChanged' });
        assert.deepEqual(events.eventNames(), []);
    }
    state.intercept = () => {
        events.emit('edit', 'unrelated.png');
        events.emit('create', { avatarId: 'unrelated.png' });
        host.extensionSettings.personaManager.favorites = [];
    };
    assert.equal((await run()).count, 1);
});
test('a silent same-path overwrite after the GET stops the ZIP, a fresh retry uses the new avatar', async t => {
    const { run, state } = setup(t, { 'c.png': 'User', 'a.png': 'Illustration' });
    const url = avatar('c.png');
    state.headers.set(url, { ETag: 'W/"first"' });
    state.headers.set(full, { ETag: '"art"' });
    state.intercept = () => {
        if (state.jobs !== 2) return;
        state.photos.set(url, png([], 4, () => [255, 255, 255]));
        state.headers.set(url, { ETag: 'W/"second"' });
    };
    await assert.rejects(run(), { message: 'backupChanged' });
    assert.deepEqual(state.calls, [url, full]);
    assert.deepEqual(state.heads, [url]);
    const { blob, issues } = await run();
    assert.deepEqual(issues, []);
    assert.equal((await read(blob)).length, 2);
    assert.deepEqual(state.heads, [url, url]);
    assert.deepEqual(state.calls, [url, full, url, full]);
});
test('only successfully archived avatar fallbacks with a version need a HEAD, using the encoded URL', async t => {
    const id = '猫 #1.png', url = avatar(encodeURIComponent(id));
    const { run, state, refs } = setup(t, { 'a.png': 'A', 'b.png': 'B', 'c.png': 'No validator', [id]: 'D', 'bad.png': 'Bad' });
    refs[id] = { ...art, key: 'cd'.repeat(16) };
    state.photos.set(url, png());
    state.photos.set(avatar('bad.png'), Buffer.from('broken'));
    for (const path of [full, url, avatar('bad.png')]) state.headers.set(path, { ETag: '"one"' });
    const { issues, count } = await run();
    assert.equal(count, 4);
    assert.deepEqual(issues.map(x => x.code), ['backupNoArt', 'backupSkipped']);
    assert.deepEqual(state.heads, [url]);
    assert.deepEqual(state.checks, [[0, 1], [1, 1]]);
    assert.equal(state.calls.filter(x => x === url).length, 1);
});
test('a changed modification time or a different length in the same second catches an overwrite without ETags', async t => {
    const { run, state } = setup(t, { 'c.png': 'User' });
    const before = 'Mon, 28 Dec 2026 01:00:00 GMT';
    state.headers.set(avatar('c.png'), { 'Last-Modified': before });
    state.head = () => new Response(null, { headers: { 'Last-Modified': 'Mon, 28 Dec 2026 01:00:01 GMT' } });
    await assert.rejects(run(), { message: 'backupChanged' });
    state.head = () => new Response(null, { headers: { 'Last-Modified': before, 'Content-Length': '12345' } });
    await assert.rejects(run(), { message: 'backupChanged' });
    state.head = () => new Response(null, { headers: { 'Last-Modified': before, 'Content-Length': '12345', 'Content-Encoding': 'gzip' } });
    assert.equal((await run()).count, 1);
});
test('verification distinguishes removed avatars, unsupported HEAD and interrupted connections', async t => {
    const { run, state } = setup(t, { 'c.png': 'User' });
    assert.equal((await run()).count, 1);
    assert.deepEqual([state.heads, state.checks], [[], []]);
    state.headers.set(avatar('c.png'), { ETag: '"one"' });
    for (const status of [404, 410, 412]) {
        state.head = () => new Response(null, { status });
        await assert.rejects(run(), { message: 'backupChanged' });
    }
    for (const status of [405, 501, 200]) {
        state.head = () => new Response(null, { status });
        assert.equal((await run()).count, 1);
    }
    state.head = () => new Response(null, { status: 503 });
    await assert.rejects(run(), { message: 'backupCheckFailed' });
    state.head = () => { throw new TypeError('offline'); };
    await assert.rejects(run(), { message: 'backupCheckFailed' });
});
test('the final profile and event checks still run after awaiting avatar headers', async t => {
    const { run, state, host, events } = setup(t);
    state.headers.set(avatar('c.png'), { ETag: '"one"' });
    const stable = () => new Response(null, { headers: { ETag: '"one"' } });
    state.head = () => { events.emit('changed', '图书室'); return stable(); };
    await assert.rejects(run(), { message: 'backupChanged' });
    state.head = () => { host.powerUserSettings.personas['a.png'] = 'New'; return stable(); };
    await assert.rejects(run(), { message: 'backupChanged' });
});
function manyAvatars(t) {
    const names = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [i + '.png', 'P' + i]));
    const lab = setup(t, names);
    for (const id of Object.keys(names)) {
        lab.state.photos.set(avatar(id), png());
        lab.state.headers.set(avatar(id), { ETag: '"same"' });
    }
    return lab;
}
test('a server that does not support HEAD receives at most the first four probes per backup', async t => {
    const { run, state } = manyAvatars(t);
    state.head = () => new Response(null, { status: 405 });
    assert.equal((await run()).count, 13);
    assert.equal(state.heads.length, 4);
    assert.equal(state.calls.length, 13);
    // A transient proxy setting must not disable checks across subsequent backups.
    delete state.head;
    assert.equal((await run()).count, 13);
    assert.equal(state.heads.length, 17);
});
test('avatar checks have bounded concurrency and release the image worker before the network pass', async t => {
    const { run, state } = manyAvatars(t);
    let busy = 0, peak = 0;
    state.head = async () => {
        assert.equal(state.ended, state.started);
        peak = Math.max(peak, ++busy);
        await new Promise(resolve => setImmediate(resolve));
        busy--;
        return new Response(null, { headers: { ETag: '"same"' } });
    };
    assert.equal((await run()).count, 13);
    assert.ok(peak > 1 && peak <= 4);
    assert.equal(state.heads.length, 13);
    assert.deepEqual(new Set(state.heads), new Set(state.calls));
    assert.deepEqual(state.checks, Array.from({ length: 14 }, (_, i) => [i, 13]));
});
for (const cancel of [true, false]) {
    test('in-flight HEADs stop and queued checks stay idle on ' + (cancel ? 'cancel' : 'mismatch'), { timeout: 3000 }, async t => {
        const { run, state, controller } = manyAvatars(t);
        const pending = [];
        state.head = (url, signal) => {
            pending.push(signal);
            if (pending.length === 1) {
                if (cancel) queueMicrotask(() => controller.abort());
                else return new Response(null, { headers: { ETag: '"different"' } });
            }
            return new Promise(() => {});
        };
        await assert.rejects(run(), { message: cancel ? 'cancel' : 'backupChanged' });
        assert.ok(pending.length > 0 && pending.length <= 4);
        assert.ok(pending.every(signal => signal.aborted));
        assert.deepEqual(state.checks, [[0, 13]]);
    });
}
test('checking backup inputs enumerates the collection once and only reparses each note once', async t => {
    let scans = 0, reads = 0;
    const names = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + '.png', '同名']));
    const { run, state, host } = setup(t, new Proxy(names, { ownKeys(obj) { scans++; return Reflect.ownKeys(obj); } }));
    const prefs = host.extensionSettings.personaManager;
    prefs.cardInfo = {};
    for (const id of Object.keys(names)) {
        prefs.illustrations[id] = art;
        prefs.cardInfo[id] = { get notes() { reads++; return '注释'; }, tags: ['海风'] };
    }
    assert.equal((await run()).count, 40);
    assert.deepEqual([scans, reads, state.calls], [1, 80, [full]]);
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

for (const stalled of ['book', 'full', 'cover', 'both']) {
    test('a stalled optional ' + stalled + ' leaves time to package the remaining sources', async t => {
        const { run, refs, state } = setup(t, { 'a.png': '春日', 'c.png': '冬日' });
        refs['a.png'] = { ...art, scaled: true };
        state.photos.set(cover, picture);
        state.photos.set(avatar('a.png'), png());
        if (stalled === 'cover') state.photos.delete(full);
        const real = fetch, time = globalThis.setTimeout, hung = [];
        // Expire only the optional read deadlines. A broken server need not reject on abort.
        replace(t, 'setTimeout', (fn, ms, ...args) => time(fn, ms > 10000 && ms < 30000 ? 20 : ms, ...args));
        replace(t, 'fetch', (url, options) => {
            if ((stalled === 'book' && url === '/api/worldinfo/get') ||
                ((stalled === 'full' || stalled === 'both') && url === full) ||
                ((stalled === 'cover' || stalled === 'both') && url === cover)) {
                hung.push(options.signal);
                return new Promise(() => {});
            }
            return real(url, options);
        });
        const { blob, count, issues } = await run();
        assert.equal(count, 2);
        assert.equal(hung.length, stalled === 'both' ? 2 : 1);
        assert.ok(hung.every(s => s.aborted));
        const [a, b] = await read(blob);
        assert.equal(b.card.profile.name, '冬日');
        assert.equal(a.card.profile.name, '春日');
        assert.equal(!!a.card.book, stalled !== 'book');
        assert.equal(!!a.card.backupFrame, ['book', 'full'].includes(stalled));
        assert.deepEqual(issues.map(x => [x.code, x.filename]), [[
            stalled === 'book' ? 'backupNoBook' : stalled === 'full' ? 'backupReduced' : 'backupNoArt', a.name,
        ]]);
    });
}

test('the last readable full image survives a combined size overflow when the cover and portrait are missing', async t => {
    const { run, state, refs, host } = setup(t, { 'a.png': '春日' });
    const crop = { x: 2010, y: 1950, size: 1200 };
    refs['a.png'] = { ...art, scaled: true, width: 3340, height: 3340, crop };
    state.photos.set(full, solidPng(3340, 3340, 0));
    host.loadWorldInfo = async () => ({ entries: [{ uid: 0, key: ['海图'], content: '月'.repeat(27000) }] });
    const { blob, issues } = await run();
    const [{ card }] = await read(blob);
    assert.deepEqual(card.backupFrame, { width: 3340, height: 3340, crop });
    assert.equal(card.book, undefined);
    assert.deepEqual(issues.map(x => x.code), ['backupNoBook']);
    assert.deepEqual(state.calls, [full, cover, avatar('a.png')]);
    assert.deepEqual(state.heads, []);
});

test('consecutive immutable PNG references share one pixel check, never the profile, book or crop', async t => {
    const { run, state, host } = setup(t, { 'a.png': '甲', 'b.png': '乙' });
    host.powerUserSettings.persona_descriptions['b.png'].lorebook = '';
    const inflate = DecompressionStream;
    let decodes = 0;
    replace(t, 'DecompressionStream', class extends inflate {
        constructor(type) { super(type); decodes++; }
    });
    // The worker bridge must not depend on Blob identity after structured clone.
    state.intercept = data => { void globalThis.onmessage({ data: structuredClone(data) }); return true; };
    const { blob, issues } = await run();
    assert.deepEqual(issues, []);
    assert.equal(decodes, 1);
    const [a, b] = await read(blob);
    assert.deepEqual(a.card.backupFrame, frame);
    assert.deepEqual(b.card.backupFrame.crop, { x: 0, y: 1, size: 2 });
    assert.deepEqual([a.card.profile.title, b.card.profile.title], ['一', '二']);
    assert.ok(a.card.book);
    assert.equal(b.card.book, undefined);
    assert.deepEqual(state.calls, [full]);
    // Same path, fresh batch: a changed or corrupt source must be checked again.
    state.photos.set(full, png([], 8));
    const changed = await run();
    assert.equal(changed.count, 0);
    assert.equal(changed.issues.length, 2);
});

for (const fallback of [true, false]) test('a truncated first response cannot poison a shared illustration, fallback=' + fallback, async t => {
    const { run, state } = setup(t, { 'a.png': '甲', 'b.png': '乙' });
    if (fallback) state.photos.set(avatar('a.png'), png());
    const get = state.photos.get.bind(state.photos);
    let first = true;
    t.mock.method(state.photos, 'get', url => {
        if (url !== full || !first) return get(url);
        first = false;
        return picture.subarray(0, -12);
    });
    const { blob, issues, count } = await run();
    assert.equal(count, fallback ? 2 : 1);
    assert.deepEqual(issues.map(row => row.name), ['甲']);
    assert.deepEqual(state.calls, [full, avatar('a.png'), full]);
    const second = (await read(blob)).at(-1).card;
    assert.equal(second.profile.title, '二');
    assert.deepEqual(second.backupFrame.crop, { x: 0, y: 1, size: 2 });
    assert.ok(second.book);
});

test('a different size record never borrows the previous art verification', async t => {
    const { run, refs, state } = setup(t, { 'a.png': '甲', 'b.png': '乙' });
    refs['b.png'] = { ...art, width: 5 };
    state.photos.set(avatar('b.png'), png());
    const { blob, issues } = await run();
    assert.deepEqual(issues.map(row => [row.name, row.code]), [['乙', 'backupNoArt']]);
    const [a, b] = await read(blob);
    assert.deepEqual(a.card.backupFrame, frame);
    assert.equal(b.card.backupFrame, undefined);
});

for (const failure of ['lateBook', 'oversizeBook']) {
    test('the cover remains available after a book failure and an unusable full image: ' + failure, async t => {
        const { run, state, refs, host } = setup(t, { 'a.png': '春日' });
        refs['a.png'] = { ...art, scaled: true, width: 3340, height: 3340 };
        state.photos.set(cover, solidPng(1024, 1024));
        const real = fetch, later = globalThis.setTimeout;
        if (failure === 'lateBook') {
            // Valid file with the wrong dimensions. Simulate reaching the book deadline before checking it.
            const now = performance.now();
            let delta = 0;
            t.mock.method(performance, 'now', () => now + delta);
            replace(t, 'setTimeout', (fn, ms, ...args) => ms > 10000 && ms < 30000 ?
                later(() => { delta = ms + 1; fn(...args); }, 20) : later(fn, ms, ...args));
            replace(t, 'fetch', (url, options) => url === '/api/worldinfo/get' ? new Promise(() => {}) : real(url, options));
        } else {
            state.photos.set(full, solidPng(3340, 3340, 0));
            host.powerUserSettings.persona_descriptions['a.png'].description = '山'.repeat(27000);
            host.loadWorldInfo = async () => ({ entries: [{ uid: 0, key: ['图'], content: '月'.repeat(2100000) }] });
        }
        const { blob, issues, count } = await run();
        assert.equal(count, 1);
        const [entry] = await read(blob);
        assert.deepEqual(issues.map(x => x.code), ['backupNoBook', 'backupReduced']);
        assert.equal(entry.card.backupFrame.width, 1024);
        assert.equal(entry.card.book, undefined);
        assert.deepEqual(state.calls, [full, cover]);
    });
}

test('reused streamed PNGs also detach tiny cards from a large source Blob', async t => {
    const { state, run } = setup(t, { 'a.png': '甲', 'b.png': '乙' });
    state.photos.set(full, png([chunk('aaAa', Buffer.alloc(8 * 1024 * 1024))]));
    const bytes = t.mock.method(Blob.prototype, 'arrayBuffer');
    const result = await run();
    assert.deepEqual(result.issues, []);
    assert.equal(result.count, 2);
    // Every output is small enough for a detached snapshot, including the second card.
    const snapshots = bytes.mock.calls.filter(call => call.this.type === 'image/png' && call.this.size < 10000);
    assert.equal(snapshots.length, 2);
    assert.deepEqual((await read(result.blob)).map(x => x.card.profile.name), ['甲', '乙']);
});

test('a restore conflict skips just that persona and reports the reason', async t => {
    const { host, run } = setup(t);
    host.extensionSettings.personaManager.restoreReview = { 'a.png': true };
    const result = await run();
    assert.equal(result.count, 2);
    assert.equal(result.total, 3);
    const blocked = result.issues.find(entry => entry.index === 1);
    assert.equal(blocked.code, 'backupSkipped');
    assert.equal(blocked.reason.message, 'restoreConflict');
});
