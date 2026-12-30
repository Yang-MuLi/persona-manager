import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Translations } from '../dist/labels.js';

const folder = new URL('../locales/', import.meta.url);
const read = id => JSON.parse(readFileSync(new URL(id + '.json', folder), 'utf8'));
const english = read('en'), chinese = read('zh-cn');
const builtins = [{ id: 'zh-cn', name: '简体中文' }, { id: 'en', name: 'English' }];
const signal = new AbortController().signal;

function setup(t, extra = [], files = {}, preference) {
    const requests = [], writes = [];
    let stored = preference;
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem() { return stored ?? null; },
        setItem(key, value) { stored = value; writes.push([key, value]); },
    } });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
        else delete globalThis.localStorage;
    });
    const data = { index: [...builtins, ...extra], en: english, 'zh-cn': chinese, ...files };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push(url.href);
        assert.equal(options.mode, 'same-origin');
        assert.equal(options.redirect, 'error');
        const id = url.href.slice(folder.href.length, -5);
        if (!Object.hasOwn(data, id)) return new Response(null, { status: 404 });
        const payload = await data[id];
        return typeof payload === 'string' ? new Response(payload) : Response.json(payload);
    });
    return { writes, requests, ids: () => requests.map(url => url.slice(folder.href.length, -5)) };
}

test('both bundled packs cover the same labels, including the drawer and languages', () => {
    assert.deepEqual(Object.keys(english).sort(), Object.keys(chinese).sort());
    for (const id of ['en', 'zh-cn']) {
        assert.ok(read('index').some(row => row.id === id && row.name));
        for (const key of ['brand', 'follow', 'language', 'langFail', 'langTemporary']) {
            assert.ok(read(id)[key]?.trim());
        }
    }
});

test('first use follows the host, manual selection and auto are local even with a legacy override', async t => {
    const { writes } = setup(t);
    const words = await Translations.open('zh_CN');
    assert.equal(words.choice, 'auto');
    assert.equal(words.text('language'), chinese.language);
    assert.deepEqual(writes, []);
    await words.choose('en', 'zh-cn', signal);
    assert.equal(words.text('language'), english.language);
    const reopened = await Translations.open('zh-cn', 'zh');
    assert.equal(reopened.choice, 'en');
    await reopened.choose('auto', 'zh-cn', signal);
    const following = await Translations.open('en-US', 'zh');
    assert.equal(following.choice, 'auto');
    assert.equal(following.current, 'en');
    assert.deepEqual(writes.map(pair => pair[1]), ['en', 'auto']);
    assert.equal(writes[0][0], writes[1][0]);
});

test('bundled Chinese starts with the index and English and never double-fetches', async t => {
    const index = Promise.withResolvers(), en = Promise.withResolvers();
    const { ids, writes } = setup(t, [], { index: index.promise, en: en.promise });
    const request = Translations.open('ZH_cn');
    const started = ids().sort();
    index.resolve(builtins);
    en.resolve(english);
    const words = await request;
    assert.deepEqual(started, ['en', 'index', 'zh-cn']);
    assert.equal(words.current, 'zh-cn');
    assert.equal(words.choice, 'auto');
    assert.deepEqual(writes, []);
    await words.choose('en', 'zh-cn', signal);
    await words.choose('auto', 'zh-cn', signal);
    assert.deepEqual(ids().sort(), started);
});

test('community locale waits for allowlist but runs alongside slow English without guessing a Chinese variant', async t => {
    const index = Promise.withResolvers(), en = Promise.withResolvers();
    const { ids } = setup(t, [], { index: index.promise, en: en.promise, 'zh-tw': { brand: '測試' } });
    const request = Translations.open('zh_TW');
    const started = ids().sort();
    index.resolve([...builtins, { id: 'zh-tw', name: '繁體中文' }]);
    await new Promise(resolve => setImmediate(resolve));
    const afterIndex = ids().sort();
    en.resolve(english);
    const words = await request;
    assert.deepEqual(started, ['en', 'index']);
    assert.deepEqual(afterIndex, ['en', 'index', 'zh-tw']);
    assert.equal(words.text('brand'), '測試');
    assert.equal(words.text('body'), english.body);
    assert.deepEqual(ids().sort(), afterIndex);
});

test('pinned English skips Chinese even on a Chinese host and failed startup can retry', async t => {
    const { ids } = setup(t, [], {}, 'en');
    const fetch = globalThis.fetch;
    let fail = true;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url.href.endsWith('/en.json') && fail) { fail = false; throw new Error('offline'); }
        return fetch(url, options);
    });
    await assert.rejects(Translations.open('zh-cn', 'zh'), /offline/);
    const words = await Translations.open('zh-cn', 'zh');
    assert.equal(words.current, 'en');
    assert.equal(words.choice, 'en');
    assert.deepEqual(ids().sort(), ['en', 'index', 'index']);
});

test('legacy zh is read once without requesting host saves and both languages are reused', async t => {
    const { requests, ids, writes } = setup(t, [{id:'fr', name:'Français'}]);
    const words = await Translations.open('en', 'zh');
    assert.equal(words.choice, 'zh-cn');
    assert.deepEqual(writes, []);
    for (const id of ['en', 'zh-cn', 'auto', 'zh-cn', 'en']) await words.choose(id, 'en', signal);
    assert.deepEqual(ids().sort(), ['en', 'index', 'zh-cn']);
    assert.ok(requests.every(url => url.startsWith(folder.href)));
});

test('community packs load on demand, use literal text and fall back per key', async t => {
    const { ids } = setup(t, [{id:'fr', name:'Français'}, {id:'pt-br',name:'Português'}], {
        fr: { brand: '<b>Profils</b>', name: 'Nom', body: 42, save: '  ', failed: 'Échec', unused: 'unknown' },
        'pt-br': { brand: 'Perfis' },
    });
    const words = await Translations.open('en');
    assert.deepEqual(ids().sort(), ['en', 'index']);
    await words.choose('auto', 'fr-FR', signal);
    assert.equal(words.current, 'fr');
    assert.equal(words.text('brand'), '<b>Profils</b>');
    assert.equal(words.text('name'), 'Nom');
    for (const key of ['body','save','title']) assert.equal(words.text(key), english[key]);
    assert.equal(words.readable(new Error('unused')), 'Échec');
    assert.equal(words.readable(new Error('constructor')), 'Échec');
    assert.equal(words.readable(new Error('badPng')), english.badPng);
    const pt = await Translations.open('pt');
    assert.equal(pt.text('brand'), 'Perfis');
});

test('bad registry entries or stale stored choices cannot supply a path', async t => {
    const bad = ['../en','en.json','https://example.org/evil','auto','nul','prn','aux','con','ZH-CN','ja-','zh%2fen'];
    const { requests, writes } = setup(t, [...bad.map(id => ({id, name:'Bad'})), {id:'en', name:'Override'}, null,
        {id:'ja', name:''}, {id:'fr', name:'x'.repeat(65)}], {}, '../fr');
    const words = await Translations.open('en-US');
    assert.deepEqual(words.entries, builtins);
    for (const id of bad.filter(id => id !== 'auto')) await assert.rejects(words.choose(id, 'en', signal), /langFail/);
    assert.equal(words.choice, 'auto');
    assert.deepEqual(writes, []);
    assert.deepEqual(requests.sort(), ['en', 'index'].map(id => new URL(id + '.json', folder).href));
});

test('missing, malformed, oversized and empty community packs never commit a preference', async t => {
    const bad = ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'];
    const { writes } = setup(t, bad.map(id => ({id,name:id})), {
        aa: '{', bb: [], cc: { unknown: 'ignored' }, dd: { body: '字'.repeat(90_000) }, ee: {},
    });
    const words = await Translations.open('zh-cn');
    for (const id of bad) await assert.rejects(words.choose(id, 'en', signal), /langFail/);
    assert.equal(words.current, 'zh-cn');
    assert.equal(words.choice, 'auto');
    assert.deepEqual(writes, []);
});

test('startup recovers from a broken index or missing selected translation', async t => {
    const { writes } = setup(t, [], { index: '{', 'zh-cn':'{' }, 'zh-cn');
    const words = await Translations.open('zh-cn');
    assert.equal(words.text('brand'), english.brand);
    assert.equal(words.current, 'en');
    assert.ok(words.entries.some(o => o.id === 'zh-cn'));
    assert.deepEqual(writes, []);
});

test('privacy restrictions and a closed dialog do not cause a server write', async t => {
    const { writes } = setup(t);
    const denied = () => { throw new Error('blocked'); };
    localStorage.getItem = localStorage.setItem = denied;
    const words = await Translations.open('en');
    const cancel = new AbortController();
    const pending = words.choose('zh-cn', 'zh-cn', cancel.signal);
    cancel.abort();
    await assert.rejects(pending, /cancel/);
    assert.equal(words.current, 'en');
    assert.equal(await words.choose('zh-cn', 'en', signal), false);
    assert.equal(words.text('brand'), chinese.brand);
    assert.deepEqual(writes, []);
});
