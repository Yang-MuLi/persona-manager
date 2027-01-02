import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artThumbUrl, artwork, artUrl, avatarMatches, confirmAvatar, linkArtwork, readArtwork, storeWithArtwork } from '../dist/art.js';

const id = 'face.png';
const base = '/user/images/Persona-Manager/';
const crop = { x: 2, y: 5, size: 10 };
const saved = { key: 'ba'.repeat(16), width: 720, height: 1080, format: 'jpg', scaled: true, crop };

// The comparison canvas must read full-resolution, unscaled rows, including the final short strip.
class ComparisonCanvas {
    constructor(width, height) {
        assert.ok(width * height * 4 <= 1024 * 1024);
        this.width = width;
        this.height = height;
    }
    getContext(kind) {
        assert.equal(kind, '2d');
        const { width, height } = this;
        const data = new Uint8ClampedArray(width * height * 4);
        return {
            drawImage(image, x, y, w, h, dx, dy, targetWidth, targetHeight) {
                assert.deepEqual([x, dx, w, targetWidth, targetHeight], [0, 0, width, width, h]);
                if (this.globalCompositeOperation === 'copy') data.fill(0);
                const start = width * dy * 4, length = width * h * 4;
                if (image.data) data.set(image.data.subarray(y * width * 4, y * width * 4 + length), start);
                else data.fill(255, start, start + length);
            },
            getImageData(x, y, w, h) {
                assert.deepEqual([x, y, w, h], [0, 0, width, height]);
                return { data };
            },
        };
    }
}

function draft(width = 720, height = 1080) {
    return {
        url: 'blob:local', crop,
        source: { width, height, format: 'jpg',
            image: new Blob(['original'], { type: 'image/jpeg' }),
            preview: new Blob(['cover'], { type: 'image/png' }) },
    };
}

function setup(t, reply) {
    const prefs = { favorites: ['other'], grid: true };
    const calls = [];
    const host = {
        extensionSettings: { personaManager: prefs },
        powerUserSettings: { personas: { [id]: 'Test' }, persona_descriptions: {} },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        saveSettingsDebounced() { calls.push({ op: 'settings' }); },
    };
    const replace = (key, value) => {
        const before = Object.getOwnPropertyDescriptor(globalThis, key);
        t.after(() => {
            if (before) Object.defineProperty(globalThis, key, before);
            else delete globalThis[key];
        });
        Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
    };
    replace('window', { SillyTavern: { getContext: () => host } });
    replace('OffscreenCanvas', ComparisonCanvas);
    replace('FileReader', class {
        async readAsDataURL(blob) {
            this.result = 'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
            this.onload();
        }
    });
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(init.mode, 'same-origin');
        assert.equal(init.redirect, 'error');
        assert.equal(init.cache, 'no-store');
        if (url.startsWith(base)) return reply(url, init);
        assert.equal(init.method, 'POST');
        assert.equal(init.headers['Content-Type'], 'application/json');
        const body = JSON.parse(await new Response(init.body).text());
        const op = url.split('/').pop();
        const path = body.path ?? (base + body.filename);
        calls.push({ op, path, body });
        if (reply) return reply(op, path, calls.length);
        return Response.json({ path });
    });
    return { host, calls, replace };
}

test('restored references are limited to local file IDs, known formats and bounded crops', () => {
    assert.equal(artUrl(saved), base + saved.key + '.jpg');
    assert.equal(artUrl(saved, true), base + saved.key + '-cover.png');
    assert.equal(artThumbUrl(saved), undefined);
    assert.equal(artThumbUrl({ ...saved, thumb: true }), base + saved.key + '-thumb.webp');
    assert.equal(artwork(id, { [id]: saved }), saved);
    assert.equal(artwork(id, { [id]: { ...saved, thumb: true } })?.thumb, true);
    assert.equal(artwork(id, Object.create({ [id]: saved })), undefined);
    for (const change of [
        { key: '../other' }, { key: 'x'.repeat(32) }, { format: 'svg' }, { format: 'png?a' },
        { width: 12289 }, { width: 5000, height: 5000 }, { height: NaN }, { scaled: 'false' }, { thumb: 'true' },
        { crop: null }, ...[{ x: -1 }, { x: 711 }, { y: 1071 }, { size: 0 }, { size: 2.5 }]
            .map(part => ({ crop: { ...crop, ...part } })),
    ]) assert.equal(artwork(id, { [id]: { ...saved, ...change } }), undefined);
});

test('native copy and delete events transfer references without keeping stale names or listeners', async t => {
    const { watchArtwork } = await import('../dist/main.js');
    const { host, calls } = setup(t);
    const listeners = new Map();
    host.eventTypes = { PERSONA_CREATED: 'added', PERSONA_DELETED: 'removed' };
    host.eventSource = {
        on: (name, fn) => listeners.set(name, fn),
        removeListener(name, fn) { assert.equal(listeners.get(name), fn); listeners.delete(name); },
    };
    const stop = watchArtwork();
    linkArtwork(id, saved);
    const created = listeners.get('added');
    // Native creation registers the target before it emits PERSONA_CREATED.
    host.powerUserSettings.personas['new.png'] = 'Copy';
    await created({ avatarId: 'new.png', duplicatedFromAvatarId: id });
    assert.equal(artwork('new.png'), saved);
    const count = calls.length;
    linkArtwork('new.png', saved);
    assert.equal(calls.length, count);
    // The native delete event is emitted after removal from both tables.
    delete host.powerUserSettings.personas[id];
    delete host.powerUserSettings.persona_descriptions[id];
    await listeners.get('removed')({ avatarId: id });
    assert.equal(artwork(id), undefined);
    assert.equal(artwork('new.png'), saved);
    await created({ avatarId: 'new.png' });
    assert.equal(artwork('new.png'), undefined);
    assert.ok(calls.every(c => c.op === 'settings'));
    stop();
    assert.equal(listeners.size, 0);
});

test('a same-ID replacement during avatar verification cannot inherit the artwork or the retry draft', async t => {
    const { host, calls, replace } = setup(t);
    const { getItem } = await import('../dist/host.js');
    const { draft: edit, Library } = await import('../dist/library.js');
    Object.assign(window, { setTimeout });
    const rows = host.powerUserSettings.persona_descriptions;
    let changes = 0;
    host.SlashCommandParser = { commands: {
        'persona-get': { callback: () => id },
        'persona-update': { callback: () => { changes++; return id; } },
    } };
    for (const samePixels of [false, true]) {
        rows[id] = { description: 'Original' };
        const original = getItem(id), f = edit(original), staged = draft();
        Object.assign(f, { art: staged, photo: staged.source.preview, preview: staged.url });
        const app = { form: f, items: [original], dirty: true, task(fn) { this.run = fn(); }, abort: new AbortController() };
        const start = calls.length, count = changes;
        replace('Image', class {
            async decode() {
                this.naturalWidth = this.naturalHeight = 5;
                if (this.src.startsWith('/')) {
                    rows[id] = { description: 'Replacement' };
                    if (!samePixels) this.naturalWidth = 3;
                }
            }
            removeAttribute() {}
        });
        for (let retry = 0; retry < 2; retry++) {
            Library.prototype.save.call(app, false);
            await assert.rejects(app.run, /conflict/);
            assert.equal(f.base, original);
            assert.equal(f.user.body, 'Original');
            assert.equal(f.art, staged);
            assert.equal(f.photo, staged.source.preview);
            assert.equal(artwork(id), undefined);
            assert.equal(getItem(id).user.body, 'Replacement');
            assert.equal(changes, count + 1);
        }
        const files = calls.slice(start);
        assert.deepEqual(files.map(c => c.op), ['upload', 'upload', 'delete', 'delete']);
        assert.deepEqual(files.slice(0, 2).map(c => c.path), files.slice(2).map(c => c.path));
    }
});

test('a native success ID with a default or stale avatar cannot confirm a photo save', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    let wrongSize = false, changed = false, cleared = 0;
    replace('Image', class {
        async decode() {
            this.naturalWidth = wrongSize && this.src.startsWith('/') ? 512 : 250;
            this.naturalHeight = 376;
            this.data = new Uint8ClampedArray(this.naturalWidth * this.naturalHeight * 4).fill(255);
            if (changed && this.src.startsWith('/')) this.data[0] = 100;
        }
        removeAttribute(name) { assert.equal(name, 'src'); cleared++; }
    });
    await confirmAvatar(id, 'blob:local');
    wrongSize = true;
    await assert.rejects(confirmAvatar(id, 'blob:local'), {message:'avatarPending'});
    wrongSize = false;
    changed = true;
    await assert.rejects(confirmAvatar(id, 'blob:local'), {message:'avatarPending'});
    assert.equal(cleared, 6);
});

test('ordinary saves and finished card imports do not use the illustration API', async t => {
    const { calls } = setup(t);
    assert.equal(await storeWithArtwork(undefined, async () => id), id);
    assert.deepEqual(calls, []);
    assert.equal(artwork(id), undefined);
});

test('avatar checks bypass the shared cache and retry a stale or failed image only once', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    const loads = [];
    let mode = 'ok';
    replace('Image', class {
        async decode() {
            this.naturalWidth = this.naturalHeight = 16;
            if (this.src.startsWith('blob:')) return;
            loads.push(this.src);
            if (loads.length > 1) return;
            if (mode === 'stale') this.naturalWidth = 512;
            if (mode === 'network') throw new Error('transient');
        }
        removeAttribute() {}
    });
    for (mode of ['ok', 'stale', 'network']) {
        loads.length = 0;
        await confirmAvatar(id, 'blob:local');
        for (const url of loads) assert.match(url, /^\/User%20Avatars\/face\.png\?pmx=[a-f0-9]{32}$/);
        assert.equal(loads.length, mode === 'ok' ? 1 : 2);
        if (mode !== 'ok') assert.notEqual(loads[0], loads[1]);
    }
});

test('a small eye-colour edit and a single pixel on the final strip cannot pass as unchanged', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    let width, height, before, after;
    replace('Image', class {
        async decode() {
            this.naturalWidth = width;
            this.naturalHeight = height;
            this.data = this.src.startsWith('blob:') ? after : before;
        }
        removeAttribute() {}
    });
    for ([width, height] of [[128, 192], [511, 767], [1024, 1024], [1207, 1234]]) {
        before = new Uint8ClampedArray(width * height * 4).fill(255);
        after = before.slice();
        if (width === 128) {
            for (let y = 84; y < 108; y++) for (const x of [32, 88]) {
                for (let i = 0; i < 8; i++) after.set([15, 50, 245], (y * width + x + i) * 4);
            }
        } else after[after.length - (width === 511 ? 4 : 1)]--;
        await assert.rejects(confirmAvatar(id, 'blob:local'), { message: 'avatarPending' });
        before.set(after);
        await confirmAvatar(id, 'blob:local');
    }
});

test('missing, blocked or incomplete canvas reads never confirm an avatar', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    replace('Image', class {
        async decode() { this.naturalWidth = 64; this.naturalHeight = 96; }
        removeAttribute() {}
    });
    for (const mode of ['missing', 'blocked', 'lost', 'short']) {
        replace('OffscreenCanvas', class {
            getContext() {
                if (mode === 'missing') return null;
                return { drawImage() {}, isContextLost: () => mode === 'lost', getImageData() {
                    if (mode === 'blocked') throw new Error('read blocked');
                    return { data: new Uint8ClampedArray(mode === 'short' ? 8 : 64 * 96 * 8) };
                } };
            }
        });
        await assert.rejects(confirmAvatar(id, 'blob:local'), { message: 'avatarPending' });
    }
});

test('canceling the crop comparison releases both images without waiting for the deadline', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    let opened = 0, closed = 0;
    replace('Image', class {
        decode() { opened++; return new Promise(() => {}); }
        removeAttribute() { closed++; }
    });
    const control = new AbortController();
    const compare = () => avatarMatches(id, 'blob:preview', { signal: control.signal });
    const first = compare();
    control.abort();
    assert.equal(await first, false);
    assert.deepEqual([opened, closed], [2, 2]);
    assert.equal(await compare(), false);
    assert.deepEqual([opened, closed], [2, 2]);
});

test('reapplying an identical crop can repair a portrait without rewriting artwork settings', async t => {
    const { calls } = setup(t);
    linkArtwork(id, saved);
    linkArtwork(id, structuredClone(saved));
    assert.equal(calls.length, 1);
    linkArtwork(id, { ...saved, crop: { ...saved.crop, x: 13 } });
    assert.equal(calls.length, 2);
});

test('an unresponsive avatar decode releases both image references at the shared deadline', async t => {
    const { replace } = setup(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    Object.assign(window, { setTimeout });
    const removed = [];
    replace('Image', class {
        decode() { return new Promise(() => {}); }
        removeAttribute(name) { assert.equal(name, 'src'); removed.push(this.src); }
    });
    const pending = confirmAvatar(id, 'blob:local');
    t.mock.timers.tick(10001);
    await assert.rejects(pending, {message:'avatarPending'});
    assert.equal(removed.length, 2);
    assert.equal(removed[0], 'blob:local');
    assert.match(removed[1], /^\/User%20Avatars\/face\.png\?pmx=/);
});

test('PNG color metadata stripped by the host does not block a matching imported card', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    const card = new Blob(['card'], { type: 'image/png' });
    let closed = 0, rawMatches = true;
    replace('Image', class {
        async decode() {
            this.naturalWidth = this.naturalHeight = 16;
            this.data = new Uint8ClampedArray(16 * 16 * 4).fill(this.src.startsWith('blob:') ? 60 : 120);
        }
        removeAttribute() {}
    });
    replace('createImageBitmap', async (image, options) => {
        assert.equal(image, card);
        assert.equal(options.colorSpaceConversion, 'none');
        const data = new Uint8ClampedArray(16 * 16 * 4).fill(rawMatches ? 120 : 60);
        return { data, width: 16, height: 16, close() { closed++; } };
    });
    await confirmAvatar(id, 'blob:local', card);
    rawMatches = false;
    await assert.rejects(confirmAvatar(id, 'blob:local', card), {message:'avatarPending'});
    assert.equal(closed, 2);
});

test('manual originals keep exact bytes, and only large sources get a separate cover', async t => {
    const { host, calls } = setup(t);
    await storeWithArtwork(draft(), async () => id);
    assert.deepEqual(calls.map(c => c.op), ['upload', 'upload', 'settings']);
    const ref = artwork(id);
    assert.ok(ref);
    assert.match(ref.key, /^[0-9a-f]{32}$/);
    assert.deepEqual(calls.slice(0, 2).map(c => c.path), [artUrl(ref), artUrl(ref, true)]);
    assert.deepEqual(calls.slice(0, 2).map(c => c.body.format), ['jpg', 'png']);
    assert.deepEqual(calls.slice(0, 2).map(c => Buffer.from(c.body.image, 'base64').toString()), ['original', 'cover']);
    assert.equal(calls[0].body.ch_name, 'Persona-Manager');
    const prefs = host.extensionSettings.personaManager;
    assert.deepEqual(prefs.favorites, ['other']);
    assert.equal(prefs.grid, true);
    assert.deepEqual(prefs.illustrations[id], { ...saved, key: ref.key });
    assert.doesNotMatch(JSON.stringify(prefs), /data:|blob:|user\/images|base64/);
    calls.length = 0;
    await storeWithArtwork(draft(600, 1024), async () => id);
    const next = artwork(id);
    assert.notEqual(next.key, ref.key);
    assert.equal(artUrl(next, true), artUrl(next));
    assert.deepEqual(calls.map(c => c.op), ['upload', 'settings']);
});

test('copy, reframe and unlink are independent and never delete or re-upload a shared original', async t => {
    const { host, calls } = setup(t);
    host.powerUserSettings.personas['copy.png'] = 'Copy';
    linkArtwork(id, saved);
    linkArtwork('copy.png', artwork(id));
    const edit = draft();
    edit.source.saved = saved;
    edit.crop = { ...crop, x: 35 };
    await storeWithArtwork(edit, async () => id);
    assert.deepEqual(artwork(id), { ...saved, crop: edit.crop });
    assert.deepEqual(artwork('copy.png'), saved);
    linkArtwork(id);
    assert.equal(artwork(id), undefined);
    assert.equal(artwork('copy.png'), saved);
    assert.ok(calls.every(c => c.op === 'settings'));
});

test('a failed cover upload rolls back only the confirmed new original and skips native writes', async t => {
    const { calls } = setup(t, (op, path, i) => i === 2 ? new Response('', { status: 503 }) : Response.json({ path }));
    linkArtwork(id, saved);
    calls.length = 0;
    let writes = 0;
    await assert.rejects(storeWithArtwork(draft(), async () => { writes++; return id; }), { message: 'artSaveFail' });
    assert.equal(writes, 0);
    assert.equal(artwork(id), saved);
    assert.deepEqual(calls.map(c => c.op), ['upload', 'upload', 'delete']);
    assert.equal(calls[2].path, calls[0].path);
    assert.notEqual(calls[2].path, artUrl(saved));
});

test('an unexpected server path is never linked or passed to delete', async t => {
    const { calls } = setup(t, () => Response.json({ path: base + 'other.png' }));
    await assert.rejects(storeWithArtwork(draft(), async () => id), { message: 'artSaveFail' });
    assert.deepEqual(calls.map(c => c.op), ['upload']);
    assert.equal(artwork(id), undefined);
});

for (const lost of ['original', 'cover']) test('a lost ' + lost + ' upload receipt leaves no orphan and retry stores one pair', async t => {
    const files = new Map(), reads = [];
    let interrupt = true, writes = 0;
    const { calls } = setup(t, (op, path) => {
        if (op.startsWith(base)) {
            reads.push(op);
            return files.has(op) ? new Response(files.get(op)) : new Response(null, { status: 404 });
        }
        if (op === 'delete') files.delete(path);
        if (op === 'upload') {
            files.set(path, Buffer.from(calls.at(-1).body.image, 'base64'));
            if (interrupt && path.endsWith('-cover.png') === (lost === 'cover')) {
                if (lost === 'original') throw new TypeError('Lost HTTP response');
                return new Response('{"path":');
            }
        }
        return Response.json({ path });
    });
    linkArtwork(id, saved);
    const pending = draft(), write = async () => { writes++; return id; };
    pending.source.image = new Blob([Buffer.alloc(300000, 8)]);
    await assert.rejects(storeWithArtwork(pending, write), { message: 'artSaveFail' });
    assert.equal(writes, 0);
    assert.equal(files.size, 0);
    assert.equal(artwork(id), saved);
    const uploaded = calls.filter(c => c.op === 'upload').map(c => c.path);
    assert.deepEqual(reads, uploaded.slice(-1));
    assert.deepEqual(calls.filter(c => c.op === 'delete').map(c => c.path), uploaded);
    interrupt = false;
    await storeWithArtwork(pending, write);
    assert.equal(writes, 1);
    assert.deepEqual([...files.keys()], [artUrl(artwork(id)), artUrl(artwork(id), true)]);
});

test('an uncertain upload never deletes a different file, even at the expected path with identical length', async t => {
    const reads = [];
    const { calls } = setup(t, op => {
        if (op === 'upload') throw new TypeError('Interrupted');
        reads.push(op);
        const bytes = Buffer.alloc(300000, 9);
        bytes[bytes.length - 1] = 10;
        return new Response(bytes);
    });
    const pending = draft();
    pending.source.image = new Blob([Buffer.alloc(300000, 9)]);
    await assert.rejects(storeWithArtwork(pending, async () => id), { message: 'artSaveFail', cause: 'artCleanupPending' });
    assert.deepEqual(reads, [calls[0].path]);
    assert.deepEqual(calls.map(c => c.op), ['upload']);
    assert.equal(artwork(id), undefined);
});

test('a rejected upload with confirmed 404 has no leftover warning, delete request or follow-up read', async t => {
    const pending = draft(200, 300), reads = [];
    const { calls } = setup(t, (op, path) => {
        if (op.startsWith(base)) { reads.push(op); return new Response(null, { status: 404 }); }
        return calls.length === 1 ? new Response(null, { status: 503 }) : Response.json({ path });
    });
    await assert.rejects(storeWithArtwork(pending, assert.fail), e => e.message === 'artSaveFail' && !e.cause);
    await storeWithArtwork(pending, async () => id);
    assert.deepEqual(reads, [calls[0].path]);
    assert.deepEqual(calls.map(c => c.op), ['upload', 'upload', 'settings']);
});

for (const fault of ['read', 'delete']) for (const scaled of [false, true]) {
    test('a lost upload reply plus failed ' + fault + ' gets one verified cleanup on retry, scaled: ' + scaled, async t => {
        const files = new Map(), reads = [];
        const pending = scaled ? draft() : draft(200, 300);
        let broken = true;
        const { calls } = setup(t, (op, path) => {
            if (op.startsWith(base)) {
                reads.push(op);
                if (broken && fault === 'read') return new Response(null, { status: 503 });
                return new Response(files.get(op));
            }
            if (op === 'upload') {
                files.set(path, Buffer.from(calls.at(-1).body.image, 'base64'));
                if (broken && scaled === path.endsWith('-cover.png')) throw new TypeError('receipt lost');
            }
            if (op === 'delete') {
                if (broken && fault === 'delete') return new Response(null, { status: 503 });
                files.delete(path);
            }
            return Response.json({ path });
        });
        linkArtwork(id, saved);
        await assert.rejects(storeWithArtwork(pending, assert.fail), { message: 'artSaveFail', cause: 'artCleanupPending' });
        assert.equal(artwork(id), saved);
        const leftovers = [...files.keys()];
        assert.equal(leftovers.length, scaled && fault === 'delete' ? 2 : 1);
        broken = false;
        reads.length = calls.length = 0;
        await storeWithArtwork(pending, async () => id);
        assert.deepEqual(reads, leftovers);
        assert.deepEqual(calls.filter(c => c.op === 'delete').map(c => c.path), leftovers);
        const ref = artwork(id);
        assert.deepEqual([...files.keys()], scaled ? [artUrl(ref), artUrl(ref, true)] : [artUrl(ref)]);
        reads.length = calls.length = 0;
        await storeWithArtwork(pending, async () => id);
        assert.deepEqual(reads, []);
        assert.ok(!calls.some(c => c.op === 'delete'));
    });
}

for (const changed of ['bytes', 'linked', 'unlinked', 'account', 'draft', 'still offline']) {
    test('cleanup leaves uncertain or referenced files alone after a change to ' + changed, async t => {
        let broken = true, first;
        const pending = draft(200, 300), reads = [];
        const { host, calls } = setup(t, (op, path) => {
            if (op.startsWith(base)) {
                reads.push(op);
                if (changed === 'still offline') throw new TypeError('offline');
                if (changed === 'unlinked') {
                    const illustration = { ...saved, key: first.slice(base.length, base.length + 32) };
                    host.extensionSettings.personaManager.unlinked = { other: [{ illustration }] };
                }
                return new Response(changed === 'bytes' ? 'altered!' : 'original');
            }
            if (op === 'delete' && broken) return new Response(null, { status: 503 });
            return Response.json({ path });
        });
        await assert.rejects(storeWithArtwork(pending, async () => { throw new Error('avatarPending'); }),
            { message: 'avatarPending', cause: 'artCleanupPending' });
        first = calls[0].path;
        assert.deepEqual(calls.map(c => c.op), ['upload', 'delete']);
        if (changed === 'account') host.powerUserSettings = structuredClone(host.powerUserSettings);
        if (changed === 'linked') {
            host.extensionSettings.personaManager.illustrations = { other: { ...saved, key: first.slice(base.length, base.length + 32) } };
        }
        calls.length = 0;
        broken = false;
        await storeWithArtwork(changed === 'draft' ? draft(200, 300) : pending, async () => id);
        assert.deepEqual(reads, ['linked', 'account', 'draft'].includes(changed) ? [] : [first]);
        assert.deepEqual(calls.map(c => c.op), ['upload', 'settings']);
        assert.notEqual(artUrl(artwork(id)), first);
    });
}

test('a hung rollback shares one deadline and cannot issue deletes after it expires', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const started = Promise.withResolvers(), response = Promise.withResolvers();
    const { calls } = setup(t, (op, path) => {
        if (op.startsWith(base)) { started.resolve(path.signal); return response.promise; }
        if (op === 'upload') throw new TypeError('lost');
        return Response.json({ path });
    });
    const pending = storeWithArtwork(draft(), assert.fail);
    const signal = await started.promise;
    t.mock.timers.tick(5001);
    await assert.rejects(pending, { message: 'artSaveFail', cause: 'artCleanupPending' });
    assert.equal(signal.aborted, true);
    response.resolve(new Response('original'));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.map(c => c.op), ['upload']);
});

test('a missing or failed native write unlinks no existing originals and releases only the new files', async t => {
    const { calls } = setup(t);
    linkArtwork(id, saved);
    calls.length = 0;
    await assert.rejects(storeWithArtwork(draft(), async () => 'missing.png'), { message: 'saveFail' });
    assert.deepEqual(calls.map(c => c.op), ['upload', 'upload', 'delete', 'delete']);
    assert.deepEqual(calls.slice(2).map(c => c.path), calls.slice(0, 2).map(c => c.path));
    assert.equal(artwork(id), saved);
    calls.length = 0;
    const edit = draft();
    edit.source.saved = saved;
    await assert.rejects(storeWithArtwork(edit, async () => { throw Error('conflict'); }), { message: 'conflict' });
    assert.deepEqual(calls, []);
});

for (const art of [true, false]) test((art ? 'manual photo' : 'finished card') + ' retries a failed avatar on the same new persona', async t => {
    const { Library } = await import('../dist/library.js');
    const { emptyProfile } = await import('../dist/profile.js');
    const { host, replace, calls } = setup(t);
    const created = 'created.png';
    let stale = true, creates = 0, updates = 0, pending;
    host.SlashCommandParser = { commands: {
        'persona-get': { callback: args => args.persona ?? id },
        'persona-create': { callback: args => {
            creates++;
            assert.equal(args.avatarPromptResize, 'false');
            host.powerUserSettings.personas[created] = args.name;
            return created;
        } },
        'persona-update': { callback: args => {
            assert.equal(args.persona, created);
            assert.equal(args.avatarPromptResize, 'false');
            updates++;
            return created;
        } },
    } };
    Object.assign(window, { setTimeout });
    replace('Image', class {
        async decode() {
            this.naturalWidth = this.src === '/img/user-default.png' ? 64 : stale && this.src.startsWith('/') ? 512 : 10;
            this.naturalHeight = 16;
        }
        removeAttribute() {}
    });
    const app = {
        task(action) { pending = action(); }, items: [], dirty: true, abort: new AbortController(),
        form: { id: null, user: { ...emptyProfile(), name: 'Test profile' }, world: '', preview: 'blob:local',
            photo: new Blob(['avatar']), ...(art ? { art: draft(100, 100) } : {}), embed: false },
        releasePhoto() {}, draw() {}, tr: s => s, note() {},
    };
    Library.prototype.save.call(app, false);
    await assert.rejects(pending, {message:'avatarPending'});
    assert.equal(app.form.id, created);
    assert.equal(app.dirty, true);
    assert.equal(artwork(created), undefined);
    stale = false;
    Library.prototype.save.call(app, false);
    await pending;
    assert.equal(app.dirty, false);
    if (art) assert.deepEqual(artwork(created).crop, crop);
    else assert.deepEqual(calls, []);
    assert.deepEqual([creates, updates], [1, 1]);
});

test('retrying a changed avatar cannot overwrite unrelated edits made before or after the failure', async t => {
    const { Library, draft: edit } = await import('../dist/library.js');
    const { list } = await import('../dist/host.js');
    const { host, replace } = setup(t);
    const live = host.powerUserSettings.persona_descriptions[id] = { title: 'base', description: 'old', lorebook: 'old' };
    const notes = { notes: 'base', tags: ['base'] };
    host.extensionSettings.personaManager.cardInfo = { [id]: notes };
    const items = list();
    const updates = [];
    let stale = true, pending;
    host.SlashCommandParser = { commands: {
        'persona-get': { callback: args => args.persona ?? id },
        'persona-update': { callback: args => {
            updates.push(Object.keys(args).sort());
            Object.assign(live, { description: args.description });
            return id;
        } },
    } };
    Object.assign(window, { setTimeout });
    replace('Image', class {
        async decode() {
            this.naturalWidth = stale && this.src.startsWith('/') ? 512 : 10;
            this.naturalHeight = 16;
        }
        removeAttribute() {}
    });
    const portrait = draft(100, 100);
    portrait.source.saved = saved;
    const app = {
        task(action) { pending = action(); }, items, dirty: true, abort: new AbortController(),
        form: { ...edit(items[0]), user: { ...items[0].user, body: 'changed' }, preview: 'blob:local',
            photo: new Blob(['avatar']), art: portrait, embed: false },
        releasePhoto() {}, draw() {}, tr: s => s, note() {},
    };
    live.title = 'external';
    live.lorebook = 'new';
    notes.notes = 'external';
    notes.tags = ['external'];
    Library.prototype.save.call(app, false);
    await assert.rejects(pending, {message:'avatarPending'});
    assert.equal(app.form.art, portrait);
    assert.equal(app.form.user.body, 'changed');
    assert.equal(app.form.user.title, 'external');
    assert.equal(app.form.world, 'new');
    assert.deepEqual(app.form.user.tags, ['external']);
    assert.notEqual(app.form.user.tags, app.items[0].user.tags);
    stale = false;
    app.form.user.body = 'old';
    notes.notes = 'newer';
    live.title = 'newer';
    Library.prototype.save.call(app, false);
    await pending;
    const keys = ['avatar', 'avatarPromptResize', 'description', 'persona'];
    assert.deepEqual(updates, [keys, keys]);
    assert.equal(live.description, 'old');
    assert.equal(app.form.user.title, 'newer');
    assert.equal(app.form.user.notes, 'newer');
});

test('full-size reads skip covers and distinguish missing, cancelled and oversized files', async t => {
    const control = new AbortController();
    let mode = 0;
    setup(t, (path, init) => {
        assert.equal(path, artUrl(saved));
        assert.equal(init.signal, control.signal);
        if (mode === 1) return new Response('', { status: 404 });
        if (mode === 2) return new Response('x', { headers: { 'Content-Length': String(33 * 1024 * 1024) } });
        if (mode === 3) throw Error('cancel');
        return new Response('original');
    });
    assert.equal(await (await readArtwork(saved, control.signal)).text(), 'original');
    mode++;
    await assert.rejects(readArtwork(saved, control.signal), { message: 'artMissing' });
    mode++;
    await assert.rejects(readArtwork(saved, control.signal), { message: 'tooLarge' });
    mode++;
    control.abort();
    await assert.rejects(readArtwork(saved, control.signal), { message: 'cancel' });
});

test('a generated webp thumbnail uploads alongside original and cover and rolls back cleanly on failure', async t => {
    const { calls } = setup(t);
    const pending = draft();
    pending.source.thumb = new Blob(['thumb'], { type: 'image/webp' });
    await storeWithArtwork(pending, async () => id);
    const ref = artwork(id);
    assert.equal(ref?.thumb, true);
    assert.deepEqual(calls.map(c => c.op), ['upload', 'upload', 'upload', 'settings']);
    assert.deepEqual(calls.slice(0, 3).map(c => c.path), [artUrl(ref), artUrl(ref, true), artThumbUrl(ref)]);
    assert.deepEqual(calls.slice(0, 3).map(c => c.body.format), ['jpg', 'png', 'webp']);
    assert.deepEqual(calls.slice(0, 3).map(c => Buffer.from(c.body.image, 'base64').toString()), ['original', 'cover', 'thumb']);

    const fail = setup(t, (op, path, i) => i === 3 ? new Response('', { status: 503 }) : Response.json({ path }));
    await assert.rejects(storeWithArtwork(pending, assert.fail), { message: 'artSaveFail' });
    assert.deepEqual(fail.calls.map(c => c.op), ['upload', 'upload', 'upload', 'delete', 'delete']);
    assert.deepEqual(fail.calls.slice(3).map(c => c.path), fail.calls.slice(0, 2).map(c => c.path));
    assert.equal(artwork(id), undefined);
});
