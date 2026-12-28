import test from 'node:test';
import assert from 'node:assert/strict';
import { Library, draft, draftChanged } from '../dist/library.js';
import { mount, unmount, watchArtwork } from '../dist/main.js';
import { Translations } from '../dist/labels.js';
import { buildBackup } from '../dist/backup.js';
import { gallerySearch, hasSameName, sameNameNumbers, textReader } from '../dist/views.js';
import { emptyProfile } from '../dist/profile.js';
import { favoriteIds, forgetFavorite } from '../dist/host.js';

function withHost(t, ctx) {
    const previous = globalThis.window;
    globalThis.window = { SillyTavern: { getContext: () => ctx, libs: {} } };
    t.after(() => {
        if (previous === undefined) delete globalThis.window;
        else globalThis.window = previous;
    });
}

test('undo compares the whole draft without clearing pending portraits, imports, books or tags', () => {
    const item = { id: 'a.png', world: 'Night', user: {
        ...emptyProfile(), name: 'Tian', body: 'A\r\nB\rC', notes: 'X\r\nY', tags: ['A','B'],
    } };
    const saved = structuredClone(item);
    const f = draft(item);
    assert.equal(draftChanged(f), false);
    const body = textReader(f.user.body), notes = textReader(f.user.notes);
    f.user.body = body('A\nB\nC!');
    f.user.notes = notes('X\nY!');
    assert.equal(draftChanged(f), true);
    f.user.body = body('A\nB\nC');
    assert.equal(draftChanged(f), true);
    f.user.notes = notes('X\nY');
    assert.equal(draftChanged(f), false);
    assert.deepEqual(f.user, saved.user);
    for (const [key, value] of Object.entries({ title: 'new', name: 'Other', position: 4, depth: 0, role: 2,
        notes: undefined, tags: ['B','A'], body:' ' })) {
        f.user[key] = value;
        assert.equal(draftChanged(f), true, key);
        f.user[key] = saved.user[key];
        assert.equal(draftChanged(f), false, key);
    }
    for (const pending of [{ source: {} }, { photo: new Blob() }, { art: {} }, { book: {}, embed: false },
        { pendingWorld: { name: 'new book' } }, { world: '' }]) {
        assert.equal(draftChanged({ ...f, ...pending }), true);
    }
    const fresh = draft();
    fresh.user.name = 'Jo';
    assert.equal(draftChanged(fresh), true);
    fresh.user.name = '';
    assert.equal(draftChanged(fresh), false);
    assert.deepEqual(item, saved);
});

test('reverting only the last edit restores save, export and switch in place', () => {
    const form = draft({ id: 'a.png', user: { ...emptyProfile(), name: 'A' }, world: '' });
    const caption = {};
    const use = { setAttribute(key, value) { this[key] = value; }, querySelector: () => caption };
    const save = {}, out = {};
    const controls = { '[data-save]': save, '[data-export]': out, '[data-use]': use };
    const editor = { querySelector: key => controls[key] };
    const panel = { querySelector: () => editor, classList: { toggle(_, value) { this.changed = value; } } };
    const app = { form, panel, dirty: false, tr: key => key };
    const change = () => Library.prototype.change.call(app);
    form.user.title = 'a';
    change();
    assert.deepEqual([app.dirty, save.disabled, out.disabled, out.title, use.title], [true, false, true, 'saveFirst', 'saveUse']);
    form.user.tags = ['one'];
    form.user.title = '';
    change();
    assert.ok(out.disabled);
    delete form.user.tags;
    change();
    assert.deepEqual([app.dirty, panel.classList.changed, save.disabled, out.disabled, out.title], [false, false, true, false, 'copyCard']);
    assert.deepEqual([use.title, use['aria-label'], caption.textContent], ['use', 'use', 'use']);
});

test('the duplicate warning and card numbers use identical trimmed, case-insensitive NFC names', () => {
    const rows = ['CaFé', 'Café   ', 'CASE', 'cafe\u0301'].map((name, i) => ({
        id: String(i), user: { ...emptyProfile(), name }, world: '',
    }));
    assert.equal(hasSameName(rows, '  CAFE\u0301 '), true);
    assert.equal(hasSameName(rows, 'case'), true);
    assert.equal(hasSameName(rows, 'cafe'), false);
    assert.equal(hasSameName(rows, ''), false);
    assert.deepEqual([...sameNameNumbers(rows)], [['0','#1'], ['1','#2'], ['3','#3']]);
    const next = rows.slice(1, 3);
    assert.equal(hasSameName(next, 'café'), true);
    assert.equal(sameNameNumbers(next).size, 0);
    assert.equal(hasSameName(next.slice(0, 1), 'CASE'), false);
});

test('plain terms skip irrelevant fields, keep matches in all five fields and never reuse a term-specific index', async t => {
    withHost(t, {});
    const profile = { ...emptyProfile(), name: 'Jo', title: '海图', body: '桥'.repeat(12500), notes: 'The Map', tags: ['MAP', '海', 'map legend'] };
    const rows = [{ user: profile, id: '1' }, { user: { ...profile, name:'海', body:'海图', notes:'x', tags:[] }, id: '2' }];
    const before = structuredClone(rows);
    const seen = [];
    globalThis.window.SillyTavern.libs.Fuse = class {
        static version = '7.1.0';
        constructor(data, opts) {
            this.data=data;
            seen.push(opts.getFn ? data.map(item => opts.keys.map(k=>opts.getFn(item,k.split('.')))) : 'all');
        }
        search() { return this.data.map((item, i) => ({ item, score: 1 - i })); }
    };
    const search = gallerySearch(rows);
    for (const term of ['海', 'map', 'jo', '五个字符长', '^Jo', 'a|b', '!海', '海 图', 'a$', '海',
        'the  map', 'map 海', 'map legend', 'map | 海', 'map !other', '"海 图"', 'map^', 'map$']) {
        const result = await search.run(term, () => true);
        assert.deepEqual(result.map(x => x.id), ['2','1']);
    }
    assert.deepEqual(seen[0], [
        [undefined,'海图',undefined,['海'],undefined],
        ['海','海图','海图',[],undefined],
    ]);
    assert.deepEqual(seen[1][0], [undefined,undefined,undefined,['MAP','map legend'],'The Map']);
    assert.deepEqual(seen[2][0], ['Jo',undefined,undefined,[],undefined]);
    assert.deepEqual(seen[3][0], [undefined,undefined,undefined,[],undefined]);
    assert.equal(seen[4], 'all');
    assert.deepEqual(seen[5], [
        [undefined,'海图',undefined,[],undefined],
        [undefined,'海图','海图',[],undefined],
    ]);
    assert.deepEqual(seen[6], seen[0]);
    assert.deepEqual(seen[7][0], [undefined,undefined,undefined,[],'The Map']);
    assert.deepEqual(seen[8][0], [undefined,undefined,undefined,[],undefined]);
    assert.deepEqual(seen[9][0], [undefined,undefined,undefined,['map legend'],undefined]);
    assert.equal(seen.length, 10);
    assert.deepEqual(rows, before);
});

test('candidate fields keep allowed fuzzy edits and fall back for incompatible Fuse modes', async t => {
    withHost(t, {});
    const variants = ['travel','Trevel','travelL','trvel','travXel','treveler','traVelogue','漫游者'];
    const rows = [{ id: 'a', user: { ...emptyProfile(), body: '图'.repeat(9000), tags: variants } }];
    let filter;
    const FakeFuse = globalThis.window.SillyTavern.libs.Fuse = class {
        static version = '7.1.0';
        constructor(_, opts) { filter = opts.getFn; }
        search() { return []; }
    };
    const run = term => gallerySearch(rows).run(term, () => true);
    await run('travel');
    assert.deepEqual(filter(rows[0], ['user','tags']), variants.slice(0,-1));
    for (let len = 5; len <= 32; ++len) {
        const term = 'abcdefghijklmnopqrstuvwxyz012345'.slice(0,len);
        await run(term);
        for (let i=0; i<len; ++i) {
            const word = term.slice(0,i) + '海' + term.slice(i+1);
            assert.equal(filter({user:{name:word}}, ['user','name']), word);
        }
    }
    for (const term of ['x'.repeat(33), 'éclair', '!foo', '^foo', 'map | 旅', '"foo bar"', 'foo$']) {
        await run(term);
        assert.equal(filter, undefined);
    }
    FakeFuse.config = { ignoreDiacritics:true };
    await run('cafe');
    assert.equal(filter, undefined);
    FakeFuse.config = {};
    FakeFuse.version = '9.0.0';
    await run('foo');
    assert.equal(filter, undefined);
});

test('a narrow library can resume an unsaved new, imported or filtered draft without rebuilding it', () => {
    for (const form of [
        { id: null, user: { name: '尚未保存' } },
        { id: null, source: { format: 'V3' }, preview: 'blob:keep', photo: new Blob(['image']) },
        { id: 'first.png', user: { notes: '未保存', tags: ['航线'] } },
    ]) {
        const initial = structuredClone(form);
        const classes = new Set(['pmx-detail']);
        let restored = 0;
        const app = {
            form, dirty: true, mobileDetail: true, filter: 'no-match', page: 2,
            modal: { classList: { add: x => classes.add(x), remove: x => classes.delete(x) } },
            gallery: { restoreScroll() { restored++; } },
            draw: assert.fail, guard: assert.fail, updateEditor: assert.fail, releasePhoto: assert.fail,
        };
        Library.prototype.returnToGallery.call(app);
        assert.equal(restored, 1);
        assert.ok(!app.mobileDetail && !classes.has('pmx-detail'));
        Library.prototype.resumeDraft.call(app);
        assert.ok(app.mobileDetail && classes.has('pmx-detail'));
        assert.equal(app.form, form);
        assert.deepEqual(app.form, initial);
        assert.deepEqual([app.dirty, app.filter, app.page], [true, 'no-match', 2]);
    }
});

test('the expanded editor guards Escape and the close icon without leaking nested or IME keys', t => {
    const oldDocument = globalThis.document, oldElement = globalThis.Element;
    class Node {
        children = [];
        classList = { add() {} };
        append(...nodes) { this.children.push(...nodes); }
        setAttribute(k, v) { this[k] = v; }
        closest() { return this; }
        close() { this.closed = true; }
    }
    globalThis.Element = Node;
    globalThis.document = { createElement: () => new Node(), createElementNS: () => new Node() };
    t.after(() => {
        if (oldDocument === undefined) delete globalThis.document;
        else globalThis.document = oldDocument;
        if (oldElement === undefined) delete globalThis.Element;
        else globalThis.Element = oldElement;
    });
    const prompts = [];
    const app = {
        tr: key => key, modal: new Node(),
        confirm(message, label, then) {
            assert.equal(message, 'discardExpanded');
            assert.equal(label, 'discardYes');
            prompts.push(then);
        },
    };
    const open = changed => Library.prototype.popup.call(app, 'body', 'pmx-expanded', changed);
    const pop = open(() => true);
    const key = (options = {}) => {
        const event = { target: pop, key: 'Escape', preventDefault() { this.defaultPrevented = true; },
            stopPropagation() { this.stopped = true; }, ...options };
        pop.onkeydown(event);
        assert.ok(event.stopped);
        return event;
    };
    assert.equal(pop.closedby, 'none');
    for (const opts of [{ key: 'Tab' }, { isComposing: true }, { keyCode: 229 }, { target: new Node() },
        { defaultPrevented: true }, { repeat: true }]) key(opts);
    assert.equal(prompts.length, 0);
    assert.ok(key().defaultPrevented);
    assert.ok(key().defaultPrevented);
    pop.children[0].children.find(node => node['aria-label'] === 'close').onclick();
    assert.equal(prompts.length, 3);
    assert.ok(!pop.closed);
    prompts.pop()();
    assert.ok(pop.closed);
    const clean = open(() => false);
    clean.oncancel({ preventDefault() {} });
    assert.ok(clean.closed);
});

test('a native action rechecks its target after the user responds to a dirty draft prompt', () => {
    let connected = true, proceed, closed = false, called = false;
    const app = { guard(action) { proceed = action; }, modal: { close() { closed = true; } } };
    Library.prototype.leave.call(app, () => { called = true; }, () => connected);
    connected = false;
    proceed();
    assert.equal(closed, false);
    assert.equal(called, false);
    connected = true;
    Library.prototype.leave.call(app, () => { called = true; }, () => connected);
    proceed();
    assert.equal(closed, true);
    assert.equal(called, true);
});

test('only the drawer gets a button at startup, after a late activation or a remount', async t => {
    const listeners = new Set(), buttons = new Set(), chatButtons = [];
    let ready = false;
    const ctx = {
        eventTypes: { APP_READY: 'ready' }, getCurrentLocale: () => 'en',
        eventSource: {
            on(key, fn) { assert.equal(key, 'ready'); listeners.add(fn); if (ready) fn(); },
            removeListener(key, fn) { assert.equal(key, 'ready'); listeners.delete(fn); },
        },
    };
    withHost(t, ctx);
    const previous = globalThis.document;
    const create = () => ({
        classList: { add() {} }, setAttribute() {}, append() {}, remove() { buttons.delete(this); },
    });
    globalThis.document = {
        getElementById: id => id === 'leftSendForm' ? { append: button => chatButtons.push(button) } : null,
        createElement: create, createElementNS: create,
        querySelector: selector => selector === '#persona-management-button h3'
            ? { parentElement: { append: button => buttons.add(button) } } : null,
    };
    t.mock.method(Translations, 'open', async () => ({ text: key => key }));
    t.after(() => {
        unmount();
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    mount();
    await flush();
    assert.equal(buttons.size, 0);
    assert.equal(listeners.size, 1);
    const stale = [...listeners][0];
    unmount();
    assert.equal(listeners.size, 0);
    mount();
    mount();
    stale();
    await flush();
    assert.equal(buttons.size, 0);
    assert.equal(listeners.size, 1);
    ready = true;
    for (const fn of [...listeners]) fn();
    await flush();
    assert.equal(buttons.size, 1);
    assert.equal(listeners.size, 0);
    unmount();
    assert.equal(buttons.size, 0);
    mount(); // 已启动的酒馆会立即补发 APP_READY。
    await flush();
    assert.equal(buttons.size, 1);
    assert.equal(listeners.size, 0);
    unmount();
    delete ctx.eventTypes.APP_READY;
    mount();
    await flush();
    assert.equal(buttons.size, 1);
    assert.deepEqual(chatButtons, []);
});

test('malformed favorites do not prevent opening the gallery or trigger settings writes', t => {
    let saves = 0;
    const prefs = { favorites: {} };
    withHost(t, { extensionSettings: { personaManager: prefs }, saveSettingsDebounced() { saves++; } });
    for (const value of [{}, null, 'a.png', false, 3]) {
        prefs.favorites = value;
        assert.deepEqual(favoriteIds(), []);
        forgetFavorite('a.png');
    }
    assert.equal(saves, 0);
    prefs.favorites = ['a.png', 4, 'b.png', 'a.png', null];
    forgetFavorite('a.png');
    assert.equal(saves, 1);
    assert.deepEqual(favoriteIds(), ['b.png']);
});

test('native deletion and avatar ID reuse remove stale favorites without repeated saves', async t => {
    const listeners = new Map();
    let saves = 0;
    const settings = { personaManager: { favorites: ['a.png', 'b.png', 'c.png'], grid: false } };
    withHost(t, {
        eventTypes: { PERSONA_CREATED: 'create', PERSONA_DELETED: 'delete' },
        eventSource: {
            on: (name, handler) => listeners.set(name, handler),
            removeListener: name => listeners.delete(name),
        },
        extensionSettings: settings, saveSettingsDebounced: () => saves++,
    });
    const stop = watchArtwork();
    await listeners.get('delete')({ avatarId: 'a.png' });
    await listeners.get('delete')({ avatarId: 'a.png' });
    await listeners.get('create')({ avatarId: 'c.png', duplicatedFromAvatarId: 'b.png' });
    await listeners.get('create')({ avatarId: 'unused.png' });
    assert.deepEqual(settings.personaManager, { favorites: ['b.png'], grid: false });
    assert.equal(saves, 2);
    stop();
    assert.equal(listeners.size, 0);
});

test('a malformed native record is reported instead of exporting a shortened or empty substitute', async t => {
    withHost(t, {
        extensionSettings: {}, powerUserSettings: { personas: { 'broken.png': 'N' },
            persona_descriptions: { 'broken.png': { description: 42 } } },
    });
    const item = { id: 'broken.png', user: { name: 'N' }, invalid: true };
    const errors = [];
    Library.prototype.export.call({
        form: draft(item), items: [item], dirty: false, tr: k => k, note: (k, bad) => errors.push([k,bad]), popup: assert.fail,
    });
    assert.deepEqual(errors, [['invalidProfile', true]]);
    const { blob, count, issues } = await buildBackup(new AbortController().signal, () => {});
    assert.equal(blob, null);
    assert.equal(count, 0);
    assert.deepEqual(issues.map(x => [x.code, x.reason?.message]), [['backupSkipped', 'invalidProfile']]);
});
