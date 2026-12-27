import test from 'node:test';
import assert from 'node:assert/strict';
import { Library } from '../dist/library.js';
import { mount, unmount, watchArtwork } from '../dist/main.js';
import { Translations } from '../dist/labels.js';
import { buildBackup } from '../dist/backup.js';
import { gallerySearch, hasSameName, sameNameNumbers } from '../dist/views.js';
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

test('quick entry waits for the loader, handles late activation and cancels a pending mount', async t => {
    const listeners = new Set(), buttons = new Set();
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
        getElementById: id => id === 'leftSendForm' ? { append: button => buttons.add(button) } : null,
        createElement: create, createElementNS: create, querySelector: () => null,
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
        form: item, items: [item], dirty: false, tr: k => k, note: (k, bad) => errors.push([k,bad]), popup: assert.fail,
    });
    assert.deepEqual(errors, [['invalidProfile', true]]);
    const { blob, count, issues } = await buildBackup(new AbortController().signal, () => {});
    assert.equal(blob, null);
    assert.equal(count, 0);
    assert.deepEqual(issues.map(x => [x.code, x.reason?.message]), [['backupSkipped', 'invalidProfile']]);
});
