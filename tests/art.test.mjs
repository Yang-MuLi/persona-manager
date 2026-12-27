import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artwork, artUrl, confirmAvatar, linkArtwork, readArtwork, storeWithArtwork } from '../dist/art.js';

const id = 'face.png';
const base = '/user/images/Persona-Manager/';
const crop = { x: 2, y: 5, size: 10 };
const saved = { key: 'ba'.repeat(16), width: 720, height: 1080, format: 'jpg', scaled: true, crop };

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
    assert.equal(artwork(id, { [id]: saved }), saved);
    assert.equal(artwork(id, Object.create({ [id]: saved })), undefined);
    for (const change of [
        { key: '../other' }, { key: 'x'.repeat(32) }, { format: 'svg' }, { format: 'png?a' },
        { width: 12289 }, { width: 5000, height: 5000 }, { height: NaN }, { scaled: 'false' },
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
    await created({ avatarId: 'new.png', duplicatedFromAvatarId: id });
    assert.equal(artwork('new.png'), saved);
    const count = calls.length;
    linkArtwork('new.png', saved);
    assert.equal(calls.length, count);
    await listeners.get('removed')({ avatarId: id });
    assert.equal(artwork(id), undefined);
    assert.equal(artwork('new.png'), saved);
    await created({ avatarId: 'new.png' });
    assert.equal(artwork('new.png'), undefined);
    assert.ok(calls.every(c => c.op === 'settings'));
    stop();
    assert.equal(listeners.size, 0);
});

test('a native success ID with a default or stale avatar cannot confirm a photo save', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    let wrongSize = false, changed = false, cleared = 0;
    replace('Image', class {
        async decode() {
            this.naturalWidth = wrongSize && this.src.startsWith('/') ? 512 : 250;
            this.naturalHeight = 376;
        }
        removeAttribute(name) { assert.equal(name, 'src'); cleared++; }
    });
    replace('OffscreenCanvas', class {
        getContext() {
            return {
                drawImage() {},
                getImageData: () => ({data: new Uint8ClampedArray([1, 1, 1, 255, changed ? 100 : 2, 1, 1, 255])}),
            };
        }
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

test('avatar checks reuse a fresh cache and recheck a stale or failed image only once', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    const loads = [];
    let mode = 'ok';
    replace('Image', class {
        async decode() {
            this.naturalWidth = this.naturalHeight = 16;
            if (this.src.startsWith('blob:')) return;
            loads.push(this.src);
            if (this.src.includes('?')) return;
            if (mode === 'stale') this.naturalWidth = 512;
            if (mode === 'network') throw new Error('transient');
        }
        removeAttribute() {}
    });
    replace('OffscreenCanvas', class { getContext() { return null; } });
    for (mode of ['ok', 'stale', 'network']) {
        loads.length = 0;
        await confirmAvatar(id, 'blob:local');
        assert.equal(loads[0], '/User%20Avatars/face.png');
        assert.equal(loads.length, mode === 'ok' ? 1 : 2);
        if (mode !== 'ok') assert.match(loads[1], /^\/User%20Avatars\/face\.png\?/);
    }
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
    assert.deepEqual(removed, ['blob:local', '/User%20Avatars/face.png']);
});

test('PNG color metadata stripped by the host does not block a matching imported card', async t => {
    const { replace } = setup(t);
    Object.assign(window, { setTimeout });
    const card = new Blob(['card'], { type: 'image/png' });
    let closed = 0, rawMatches = true;
    replace('Image', class {
        async decode() { this.naturalWidth = this.naturalHeight = 16; }
        removeAttribute() {}
    });
    replace('createImageBitmap', async (image, options) => {
        assert.equal(image, card);
        assert.equal(options.colorSpaceConversion, 'none');
        return { raw: true, width: 16, height: 16, close() { closed++; } };
    });
    replace('OffscreenCanvas', class {
        getContext() {
            let raw = false;
            return {
                drawImage(source, x, y) { if (!y) raw = source.raw; },
                getImageData: () => ({ data: new Uint8ClampedArray([raw && rawMatches ? 120 : 60, 0, 0, 255, 120, 0, 0, 255]) }),
            };
        }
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
    const { calls } = setup(t);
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
            this.naturalWidth = stale && this.src.startsWith('/') ? 512 : 10;
            this.naturalHeight = 16;
        }
        removeAttribute() {}
    });
    replace('OffscreenCanvas', class { getContext() { return null; } });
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
    const { Library } = await import('../dist/library.js');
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
    replace('OffscreenCanvas', class { getContext() { return null; } });
    const portrait = draft(100, 100);
    portrait.source.saved = saved;
    const app = {
        task(action) { pending = action(); }, items, dirty: true, abort: new AbortController(),
        form: { id, user: { ...items[0].user, body: 'changed' }, world: 'old', preview: 'blob:local',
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
