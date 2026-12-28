import test from 'node:test';
import assert from 'node:assert/strict';
import {
    activate, bindNewBook, current, duplicate, linkFlags, links, list, loadPortrait, portrait,
    readBook, remove, stillBound, storePerson, toggleLock,
} from '../dist/host.js';
import { boundedRead } from '../dist/jobs.js';
import { normalizeBook } from '../dist/lore.js';
import { lore, native } from './demo.mjs';

const first = 'alpha.png', second = 'beta.png';
const text = '{{user}} | a "quoted" line\n<map> {{date}} / {{char}}';

// No real host, HTTP requests, persistent globals or user cards are needed.
function setup(t) {
    const commands = {};
    const calls = [], requests = [], events = [];
    const state = { active: first, books: [], request: () => assert.fail('Unexpected fetch') };
    const host = {
        powerUserSettings: {
            personas: { [first]: 'Alex', [second]: 'Alex' },
            persona_descriptions: {
                [first]: {
                    title: 'First', description: 'One', position: 4, depth: 5, role: 1, lorebook: 'Library',
                    connections: [{ type: 'character', id: 'map.png' }, { type: 'group', id: 'g2' }],
                },
                [second]: { title: 'Second', description: 'Two', position: 0, depth: 2, role: 0, lorebook: '' },
            },
            default_persona: first,
        },
        SlashCommandParser: { commands },
        characters: [{ avatar: 'map.png', name: 'Mapper' }],
        groups: [{ id: 'g1', name: 'Land' }, { id: 'g2', name: 'Sea' }],
        characterId: 0, groupId: null, chatMetadata: {}, getCurrentChatId: () => 'chat-1',
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getWorldInfoNames: () => [...state.books],
        updateWorldInfoList: async () => {},
        loadWorldInfo: async () => structuredClone(native),
        convertCharacterBook: book => ({ converted: book.name, entries: structuredClone(book.entries) }),
        eventTypes: { WORLDINFO_UPDATED: 'bookSaved' },
        eventSource: { async emit(...args) { events.push(args); } },
    };

    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { SillyTavern: { getContext: () => host } } });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'window', previous);
        else delete globalThis.window;
    });
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        requests.push({ url, init });
        return state.request(url, init);
    });
    function on(name, handler) {
        commands['persona-' + name] = {
            callback(args, value) {
                calls.push({ name, args, value });
                return handler(args, value);
            },
        };
    }
    on('get', args => args.persona ?? state.active);
    return { host, state, on, calls, requests, events };
}

function setupInfo(t, cardInfo = {}) {
    const context = setup(t);
    const { host } = context;
    host.extensionSettings = { personaManager: { favorites: [second], grid: true, cardInfo } };
    host.saveSettingsDebounced = t.mock.fn();
    host.tagMap = { 'map.png': ['native'] };
    return {
        ...context, info: () => host.extensionSettings.personaManager.cardInfo,
        saves: () => host.saveSettingsDebounced.mock.callCount(),
    };
}

test('card-only edits stay with one avatar, omit empty fields and never invoke a native update', async t => {
    const { host, state, calls, info, saves } = setupInfo(t);
    const before = structuredClone(host.powerUserSettings);
    const original = list()[0];
    const user = { ...original.user, notes: text, tags: [' 研究 ', 'Café', 'Cafe\u0301', '研究'] };
    state.active = second;
    assert.equal(await storePerson(first, user, original.world, null, original), first);
    const expected = { notes: text, tags: ['研究', 'Café'] };
    assert.deepEqual(info(), { [first]: expected });
    assert.deepEqual(list()[0].user, { ...original.user, ...expected });
    assert.equal(list()[1].user.notes, undefined);
    user.tags.push('unsaved');
    list()[0].user.tags.push('draft');
    assert.deepEqual(info()[first], expected);
    await storePerson(first, { ...original.user, ...expected }, original.world, null, original);
    assert.equal(saves(), 1);
    const loaded = list()[0];
    await storePerson(first, { ...loaded.user, notes: ' ', tags: [] }, loaded.world, null, loaded);
    assert.deepEqual(info(), {});
    assert.deepEqual(list()[0], original);
    assert.equal(saves(), 2);
    assert.ok(calls.every(c => c.name === 'get'));
    assert.deepEqual(host.powerUserSettings, before);
    assert.deepEqual(host.tagMap, { 'map.png': ['native'] });
    assert.deepEqual(host.extensionSettings.personaManager.favorites, [second]);
});

test('restored settings only contribute own, portable fields and cannot leak inherited records into a copy', async t => {
    const refs = Object.create({ [second]: { notes: 'inherited' } });
    refs[first] = Object.assign(Object.create({ notes: 'inherited' }), {
        tags: ['A', {}, 'B'], limited: true, title: 'override', body: 'override', world: 'override',
    });
    const { host, on, info } = setupInfo(t, refs);
    const [a, b] = list();
    assert.deepEqual(a.user.tags, ['A', 'B']);
    assert.equal(a.user.title, 'First');
    assert.equal(a.user.body, 'One');
    assert.equal(a.world, 'Library');
    assert.ok(!('notes' in a.user) && !('limited' in a.user) && !('notes' in b.user));
    const id = '__proto__';
    on('duplicate', () => {
        host.powerUserSettings.personas = { ...host.powerUserSettings.personas, [id]: 'Alex' };
        return id;
    });
    await duplicate(first);
    assert.ok(Object.hasOwn(info(), id));
    assert.equal(Object.getPrototypeOf(info()), Object.prototype);
    assert.deepEqual(info()[id], { tags: ['A', 'B'] });
});

test('malformed native records stay editable without stringifying objects or leaking avatar identifiers', async t => {
    const { host, on, calls } = setupInfo(t);
    const { personas, persona_descriptions: descriptions } = host.powerUserSettings;
    const bad = { toString() { assert.fail('object was coerced'); } };
    personas[first] = 123;
    descriptions[first] = { description: 5, title: bad, lorebook: bad, connections: [null, {}, { type:'character', id:'map.png' }] };
    const hidden = 'private/avatar.png';
    personas[hidden] = bad;
    descriptions[hidden] = 7;
    descriptions[second] = { title: null, description: undefined, lorebook: null };
    const [old, good, broken] = list();
    assert.equal(old.invalid, true);
    assert.deepEqual([old.user.name, old.user.body, old.user.title, old.world], ['123', '5', '', '']);
    assert.equal(broken.invalid, true);
    assert.equal(broken.user.name, '');
    assert.equal(good.invalid, undefined);
    assert.deepEqual([good.user.title, good.user.body, good.world], ['', '', '']);
    assert.deepEqual(links(first).names, ['Mapper']);
    assert.equal(linkFlags(first, host).character, true);
    on('update', args => {
        for (const key of ['title', 'description', 'lorebook']) {
            if (key in args) descriptions[first][key] = args[key];
        }
        if ('name' in args) personas[first] = args.name;
        return first;
    });
    await storePerson(first, { ...old.user, title: 'repaired' }, '', null, old);
    assert.deepEqual(calls.at(-1).args, { persona:first, title:'repaired' });
    assert.equal(personas[first], 123);
    assert.equal(descriptions[first].description, 5);
    assert.equal(descriptions[first].lorebook, bad);
    const amended = list()[0];
    await storePerson(first, { ...amended.user, name:'New name', body:'New body' }, 'Book', null, amended);
    assert.equal(list()[0].invalid, undefined);
    assert.deepEqual(calls.at(-1).args, { persona:first, name:'New name', description:'New body', lorebook:'Book' });
});

test('unportable native fields are marked for backup without truncating or replacing originals', t => {
    const { host, info } = setupInfo(t);
    const { personas, persona_descriptions: descriptions } = host.powerUserSettings;
    const longName = 'X'.repeat(161);
    for (const name of ['', '   ', '<bad>', 'X\nY', longName]) {
        personas[first] = name;
        assert.equal(list()[0].invalid, true);
        assert.equal(list()[0].user.name, name);
    }
    personas[first] = 'Valid';
    for (const field of [{ title: 'a'.repeat(301) }, { description: 'b'.repeat(256001) },
        { position: 50 }, { depth: -1 }, { role: 9 }]) {
        descriptions[first] = field;
        assert.equal(list()[0].invalid, true);
        assert.deepEqual(descriptions[first], field);
    }
    descriptions[first] = {};
    for (const fields of [{ notes: 'x'.repeat(256001) }, { tags: ['A', {}] }, { tags: [{}] }]) {
        info()[first] = fields;
        assert.equal(list()[0].invalid, true);
        assert.equal(info()[first], fields);
    }
    delete info()[first];
    assert.equal(list()[0].invalid, undefined);
    personas['\ud800.png'] = 'bad id';
    assert.equal(list().at(-1).invalid, true);
    assert.equal(portrait('\ud800.png'), '/img/user-default.png');
    assert.ok(portrait('🌺.png').startsWith('/User%20Avatars/'));
});

test('create binds notes and tags to a confirmed new avatar only, outside native fields', async t => {
    const { host, calls, on, info, saves } = setupInfo(t);
    const user = { ...list()[0].user, notes: text, tags: ['📚'] };
    delete host.extensionSettings.personaManager;
    on('create', () => second);
    await assert.rejects(storePerson(null, user, '', null), { message: 'saveFail' });
    assert.equal(saves(), 0);
    await assert.rejects(storePerson(null, { ...user, tags: ['bad\nvalue'] }, '', null), { message: 'tooMuchText' });
    assert.equal(calls.length, 1);
    on('create', args => {
        assert.equal(args.title, 'First');
        assert.equal(args.description, 'One');
        assert.equal('notes' in args || 'tags' in args || 'creator_notes' in args, false);
        host.powerUserSettings.personas['new.png'] = args.name;
        return 'new.png';
    });
    await storePerson(null, user, '', null);
    assert.equal(saves(), 1);
    assert.deepEqual(info(), { 'new.png': { notes: text, tags: ['📚'] } });
    on('update', () => first);
    const saved = list().find(item => item.id === 'new.png');
    await assert.rejects(storePerson(saved.id, { ...saved.user, title: 'New', notes: 'changed' }, '', null, saved),
        { message: 'saveFail' });
    assert.equal(info()[saved.id].notes, text);
    assert.equal(saves(), 1);
});

test('notes and tags resolve conflicts independently before and after asynchronous host writes', async t => {
    const { calls, on, info, saves } = setupInfo(t, { [first]: { notes: 'base', tags: ['initial'] } });
    const base = list()[0];
    const save = patch => storePerson(first, { ...base.user, ...patch }, base.world, null, base);
    info()[first].notes = 'external';
    await assert.rejects(save({ notes: 'mine', title: 'No' }), { message: 'conflict' });
    assert.ok(calls.every(c => c.name === 'get'));
    await save({ tags: ['edited'] });
    assert.deepEqual(info()[first], { notes: 'external', tags: ['edited'] });
    await assert.rejects(save({ tags: ['again'] }), { message: 'conflict' });
    await save({ notes: 'external', tags: ['edited'] });
    assert.equal(saves(), 1);
    const fresh = list()[0];
    on('update', args => {
        assert.deepEqual(args, { persona: first, title: 'New' });
        info()[first].tags = ['during update'];
        return first;
    });
    const edit = patch => storePerson(first, { ...fresh.user, title: 'New', ...patch }, fresh.world, null, fresh);
    await assert.rejects(edit({ tags: ['local'] }), { message: 'conflict' });
    assert.deepEqual(info()[first].tags, ['during update']);
    await edit({ notes: 'merged' });
    assert.deepEqual(info()[first], { notes: 'merged', tags: ['during update'] });
    assert.equal(saves(), 2);
});

test('native persona events sync card info without artwork and command fallbacks are idempotent', async t => {
    const { watchArtwork } = await import('../dist/main.js');
    const { host, on, info, saves } = setupInfo(t, { [first]: { notes: text, tags: ['A'] } });
    const listeners = new Map();
    host.eventTypes = { PERSONA_CREATED: 'added', PERSONA_DELETED: 'removed' };
    host.eventSource = {
        on(name, fn) { listeners.set(name, fn); },
        removeListener(name, fn) { assert.equal(listeners.get(name), fn); listeners.delete(name); },
    };
    const stop = watchArtwork();
    const copy = 'copy.png';
    on('duplicate', async () => {
        host.powerUserSettings.personas[copy] = 'Alex';
        await listeners.get('added')({ avatarId: copy, duplicatedFromAvatarId: first });
        assert.deepEqual(info()[copy], info()[first]);
        return copy;
    });
    await duplicate(first);
    assert.equal(saves(), 1);
    assert.notEqual(info()[copy].tags, info()[first].tags);
    await listeners.get('added')({ avatarId: copy });
    assert.equal(info()[copy], undefined);
    await listeners.get('added')({ avatarId: copy, duplicatedFromAvatarId: first });
    on('delete', async () => {
        delete host.powerUserSettings.personas[copy];
        await listeners.get('removed')({ avatarId: copy });
        assert.equal(info()[copy], undefined);
        return 'true';
    });
    assert.equal(await remove(copy), true);
    assert.equal(saves(), 4);
    stop();
    assert.equal(listeners.size, 0);
    on('duplicate', () => { host.powerUserSettings.personas[copy] = 'Alex'; return copy; });
    await duplicate(first);
    assert.deepEqual(info()[copy], info()[first]);
    on('delete', () => 'false');
    assert.equal(await remove(copy), false);
    assert.deepEqual(info()[copy], info()[first]);
    on('delete', () => { delete host.powerUserSettings.personas[copy]; return 'true'; });
    assert.equal(await remove(copy), true);
    assert.deepEqual(info(), { [first]: { notes: text, tags: ['A'] } });
    assert.equal(saves(), 6);
});

test('two identical display names are selected by avatar, then checked against the active avatar', async t => {
    const { on, state, calls } = setup(t);
    assert.equal(await current(), first);
    on('set', (args, value) => {
        assert.deepEqual(args, { mode: 'lookup' });
        state.active = value;
    });
    await activate(second);
    assert.equal(state.active, second);
    assert.deepEqual(calls.map(c => c.name), ['get', 'get', 'set', 'get']);
    assert.equal(calls[1].args.persona, second);
    on('set', () => '');
    await assert.rejects(activate(first), { message: 'switchFail' });
});

test('name matching another avatar cannot redirect a write, delete, copy or selection', async t => {
    const { host, on, calls } = setup(t);
    host.powerUserSettings.personas[second] = first;
    on('get', () => second);
    const item = list().find(i => i.id === first);
    item.user.body = text;
    await assert.rejects(storePerson(first, item.user, item.world, null), { message: 'missing' });
    await assert.rejects(remove(first), { message: 'missing' });
    await assert.rejects(duplicate(first), { message: 'missing' });
    await assert.rejects(activate(first), { message: 'missing' });
    assert.equal(calls.length, 4);
    assert.ok(calls.every(c => c.name === 'get' && c.args.persona === first && c.args.field === 'avatar'));
    assert.equal(host.powerUserSettings.persona_descriptions[first].description, 'One');
});

test('missing host features stop the operation before any fallback write or fetch', async t => {
    const { host, calls, requests } = setup(t);
    await assert.rejects(storePerson(null, { ...list()[0].user, notes: text }, '', null), { message: 'hostVersion' });
    delete host.SlashCommandParser.commands['persona-get'];
    await assert.rejects(activate(first), { message: 'hostVersion' });
    delete host.getRequestHeaders;
    await assert.rejects(bindNewBook(normalizeBook(lore, 'Book')), { message: 'hostVersion' });
    assert.equal(calls.length, 0);
    assert.equal(requests.length, 0);
});

test('unchanged profiles are not rewritten, edits send only differing fields as literal arguments', async t => {
    const { on, calls } = setup(t);
    on('update', args => args.persona);
    const { id, user, world } = list().find(item => item.id === first);
    assert.equal(await storePerson(id, user, world, null), first);
    assert.deepEqual(calls.map(c => c.name), ['get']);
    assert.equal(await storePerson(id, { ...user, body: text }, world, null), first);
    assert.deepEqual(calls.at(-1), { name: 'update', args: { persona: id, description: text }, value: '' });
    await storePerson(id, { ...user, depth: 0, role: 0, title: '' }, '', null);
    assert.deepEqual(calls.at(-1).args, { persona: id, descriptionDepth: '0', descriptionRole: '0', title: '', lorebook: '' });
    on('update', () => second);
    await assert.rejects(storePerson(id, { ...user, name: 'New' }, world, null), { message: 'saveFail' });
});

test('create sends a separate user record, preserves text and does not silently switch', async t => {
    const { host, on, calls } = setup(t);
    const { user } = list()[0];
    const copy = 'third.png';
    on('create', args => {
        host.powerUserSettings.personas[copy] = args.name;
        return copy;
    });
    assert.equal(await storePerson(null, { ...user, body: text }, 'Library', null), copy);
    assert.deepEqual(calls[0].args, {
        name: 'Alex', title: 'First', description: text, descriptionPosition: '4', descriptionDepth: '5',
        descriptionRole: '1', lorebook: 'Library', select: 'false',
    });
    assert.equal(await current(), first);
    on('create', () => 'unregistered.png');
    await assert.rejects(storePerson(null, user, '', null), { message: 'saveFail' });
    on('create', () => first);
    await assert.rejects(storePerson(null, user, '', null), { message: 'saveFail' });
    await assert.rejects(storePerson(null, { ...user, name: '   ' }, '', null), { message: 'noName' });
    assert.equal(calls.filter(c => c.name === 'create').length, 3);
});

test('duplicate requires a new id and delete honors cancellation and actual host state', async t => {
    const { host, on, calls } = setup(t);
    on('duplicate', () => first);
    await assert.rejects(duplicate(first), { message: 'saveFail' });
    on('duplicate', () => second);
    await assert.rejects(duplicate(first), { message: 'saveFail' });
    on('duplicate', () => {
        host.powerUserSettings.personas['third.png'] = 'Alex';
        return 'third.png';
    });
    assert.equal(await duplicate(first), 'third.png');
    assert.deepEqual(calls.at(-1).args, { persona: first, select: 'false' });
    on('delete', () => 'false');
    assert.equal(await remove(second), false);
    assert.deepEqual(calls.at(-1).args, { persona: second, silent: 'false' });
    on('delete', () => 'true');
    assert.equal(await remove(second), false);
    on('delete', ({ persona }) => {
        delete host.powerUserSettings.personas[persona];
        return 'true';
    });
    assert.equal(await remove(second), true);
    await assert.rejects(remove(second), { message: 'missing' });
});

test('chat locks take precedence over defaults, and group connections replace character context', t => {
    const { host } = setup(t);
    assert.deepEqual(links(first).flags, { default: true, chat: false, character: true });
    assert.deepEqual(links(first).names, ['Mapper', 'Sea']);
    assert.deepEqual(links(first, host, false).names, []);
    assert.equal(links(first).temporary, false);
    assert.equal(links(second).temporary, true);
    host.chatMetadata.persona = second;
    assert.equal(links(first).temporary, true);
    assert.equal(links(second).temporary, false);
    assert.equal(links(second).flags.chat, true);
    host.groupId = 'g1';
    assert.equal(links(first).flags.character, false);
    host.groupId = 'g2';
    host.characterId = null;
    assert.equal(links(first).hasChat, true);
    assert.equal(links(first).flags.character, true);
});

test('locks are limited to the active persona and require an observable state change', async t => {
    const { host, calls, on } = setup(t);
    on('lock', () => 'true');
    await assert.rejects(toggleLock(second, 'default'), { message: 'missing' });
    host.characterId = null;
    await assert.rejects(toggleLock(first, 'character'), { message: 'noChat' });
    await assert.rejects(toggleLock(first, 'chat'), { message: 'noChat' });
    assert.ok(calls.every(c => c.name === 'get'));
    await assert.rejects(toggleLock(first, 'default'), { message: 'failed' });
    host.characterId = 0;
    on('lock', ({ type }, value) => {
        assert.equal(type, 'chat');
        assert.equal(value, 'toggle');
        host.chatMetadata.persona = host.chatMetadata.persona ? undefined : first;
    });
    await toggleLock(first, 'chat');
    assert.equal(links(first).flags.chat, true);
    await toggleLock(first, 'chat');
    assert.equal(links(first).flags.chat, false);
});

test('new lorebooks refresh names and save an independent copy before announcing the link', async t => {
    const { host, state, requests, events } = setup(t);
    const book = normalizeBook(lore, 'Fallback');
    let refreshes = 0;
    host.updateWorldInfoList = async () => { refreshes++; };
    state.request = async (url, init) => {
        if (url === '/api/settings/get') {
            assert.equal(init.mode, 'same-origin');
            assert.equal(init.redirect, 'error');
            state.books = [book.name, book.name + ' (2)'];
            return Response.json({ world_names: state.books });
        }
        const { name, data } = JSON.parse(init.body);
        assert.equal(url, '/api/worldinfo/edit');
        assert.equal(init.method, 'POST');
        assert.equal(init.mode, 'same-origin');
        assert.equal(init.redirect, 'error');
        assert.deepEqual(init.headers, host.getRequestHeaders());
        assert.equal(name, book.name + ' (3)');
        assert.equal(data.converted, name);
        assert.deepEqual(data.entries, book.entries.map(e => ({ ...e, uid: e.id, characterFilter: [] })));
        assert.equal(book.entries.some(e => 'characterFilter' in e || 'uid' in e), false);
        assert.equal(events.length, 0);
        state.books.push(name);
        return Response.json({ ok: true });
    };
    const savedName = await bindNewBook(book);
    assert.equal(book.name, lore.name);
    assert.equal(savedName, book.name + ' (3)');
    assert.equal(refreshes, 1);
    assert.equal(requests.length, 2);
    assert.deepEqual(events, [['bookSaved', savedName, JSON.parse(requests[1].init.body).data]]);
    const linked = await readBook(savedName);
    assert.equal(linked.name, savedName);
    assert.equal(linked.entries[0].content, native.entries[4].content);
    await assert.rejects(readBook('Missing'), { message: 'missingBook' });
});

test('native deletion can remove the correct original before reusing its UID', async t => {
    const { host, state } = setup(t);
    const book = normalizeBook({ entries: [
        { id: 8, name: '面包', priority: 6, content: '预热' },
        { id: 0, name: '生日会', priority: 88, content: '蛋糕' },
    ] }, '厨房');
    let stored;
    host.convertCharacterBook = source => ({
        originalData: source,
        entries: Object.fromEntries(source.entries.map(e => [e.id, { uid: e.id, key: e.keys, content: e.content }])),
    });
    state.request = (url, init) => {
        if (url === '/api/settings/get') return Response.json({ world_names: [] });
        const { name, data } = JSON.parse(init.body);
        state.books.push(name);
        stored = data;
        return Response.json({ ok: true });
    };
    host.loadWorldInfo = async () => structuredClone(stored);
    const name = await bindNewBook(book);
    const originals = stored.originalData.entries;
    assert.deepEqual(originals.map(e => e.uid), [8, 0]);
    assert.equal((await readBook(name)).entries[0].name, '生日会');
    delete stored.entries[0];
    const index = originals.findIndex(e => e.uid === 0);
    assert.equal(index, 1);
    originals.splice(index, 1);
    stored.entries[0] = { uid: 0, comment: '煮粥', key: ['小米'], content: '小米熬粥。' };
    const [fresh, kept] = (await readBook(name)).entries;
    assert.equal(fresh.content, '小米熬粥。');
    assert.equal(fresh.name, undefined);
    assert.equal(fresh.priority, undefined);
    assert.equal(kept.name, '面包');
    assert.equal(kept.priority, 6);
    assert.equal('uid' in kept, false);
    assert.equal(book.entries.some(e => 'uid' in e), false);
});

test('network, server, malformed or unconfirmed saves do not announce a successful book', async t => {
    const { state, requests, events } = setup(t);
    const book = normalizeBook(lore, 'Fallback');
    const failures = [
        () => { throw new TypeError('offline'); },
        () => Response.json({ ok: true }, { status: 500 }),
        () => Response.json({ ok: false }),
        () => new Response('bad response'),
        () => Response.json({ ok: true }), // The refreshed list still lacks the book.
    ];
    for (const request of failures) {
        state.request = (url, init) => url === '/api/settings/get' ? Response.json({world_names:[]}) : request(url,init);
        await assert.rejects(bindNewBook(book));
    }
    assert.equal(requests.length, 2 * failures.length);
    assert.deepEqual(events, []);
});

test('portrait URLs stay on the same origin and failed loads return no image', async t => {
    const { state, requests } = setup(t);
    const signal = new AbortController().signal;
    assert.equal(portrait('A #1.png'), '/User%20Avatars/A%20%231.png');
    assert.equal(portrait('A #1.png', true), '/thumbnail?type=persona&file=A%20%231.png');
    for (const invalid of ['', '..', 'a/b', 'a\\b']) assert.equal(portrait(invalid), '/img/user-default.png');
    await assert.rejects(loadPortrait('missing.png', signal), { message: 'missing' });
    assert.equal(requests.length, 0);
    state.request = () => new Response(null, { status: 404 });
    await assert.rejects(loadPortrait(first, signal), { message: 'photoFail' });
    assert.equal(requests[0].init.mode, 'same-origin');
    assert.equal(requests[0].init.redirect, 'error');
    assert.equal(requests[0].init.signal, signal);
});

test('an untouched draft field cannot overwrite another extension’s edit', async t => {
    const { host, on, calls } = setup(t);
    on('update', args => args.persona);
    const original = list()[0];
    const live = host.powerUserSettings.persona_descriptions[first];
    live.description = 'edited elsewhere';
    live.lorebook = 'New World';
    await storePerson(first, { ...original.user, title: 'New title' }, original.world, null, original);
    assert.deepEqual(calls.at(-1).args, { persona:first, title:'New title' });
    await assert.rejects(storePerson(first, { ...original.user, body:'conflict' }, original.world, null, original),
        { message:'conflict' });
    await assert.rejects(storePerson(first, original.user, 'Different book', null, original), { message:'conflict' });
    await storePerson(first, { ...original.user, body:live.description }, original.world, null, original);
    assert.equal(calls.filter(c => c.name === 'update').length, 1);
    await assert.rejects(storePerson(second, original.user, '', null, original), { message:'missing' });
});

test('tile flags skip chat queries and detailed names preserve order across groups and characters', t => {
    const { host } = setup(t);
    let lookups = 0;
    host.getCurrentChatId = () => { lookups++; return 'chat'; };
    host.powerUserSettings.persona_descriptions[first].connections.push(
        { type:'character', id:'missing' }, { type:'group', id:'g1' }, { type:'character', id:'map.png' });
    for (let i = 0; i < 500; i++) assert.equal(linkFlags(first,host).character,true);
    assert.equal(lookups,0);
    assert.deepEqual(links(first).names,['Mapper','Sea','missing','Land','Mapper']);
    assert.equal(lookups,1);
});

test('malformed connection values have no effect on flags, names or the portable profile', t => {
    const { host } = setup(t);
    const desc = host.powerUserSettings.persona_descriptions[first];
    const bad = [null, false, 0, 'old', {}, { type: 'unknown', id: 'map.png' },
        { type: 'group', id: null }, { type: 'character', id: ' ' }, { type: 'group', id: 5 }];
    desc.connections = bad;
    assert.equal(linkFlags(first, host).character, false);
    assert.deepEqual(links(first).names, []);
    host.groupId = 'g2';
    desc.connections = [...bad, { type: 'group', id: 'g2' }, { type: 'character', id: 'map.png' },
        { type: 'group', id: 'other' }, { type: 'character', id: 'unknown.png' }];
    assert.equal(linkFlags(first, host).character, true);
    assert.deepEqual(links(first).names, ['Sea', 'Mapper', 'other', 'unknown.png']);
    assert.equal(list()[0].invalid, undefined);
    assert.equal(desc.connections.length, bad.length + 4);
});

test('unverified fresh names block a write, even if an old host list exists', async t => {
    const { state, requests, events } = setup(t);
    state.books.push('Stale');
    for (const bad of [null, {world_names:'Books'}, {world_names:[null]}, {world_names:[{}]}, {}]) {
        state.request = () => Response.json(bad);
        await assert.rejects(bindNewBook(normalizeBook(lore,'A')), { message:'bookFail' });
    }
    assert.ok(requests.every(r => r.url === '/api/settings/get'));
    assert.deepEqual(events, []);
});

test('oversized headers and unknown-length streams stop without reading an unbounded image', async t => {
    const { state } = setup(t);
    const signal = new AbortController().signal;
    let cancelled = 0;
    function body(length) {
        return new Response(new ReadableStream({
            pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
            cancel() { cancelled++; },
        }), { headers: length ? { 'content-length': String(length) } : {} });
    }
    state.request = () => body(32 * 1024 * 1024 + 1);
    await assert.rejects(loadPortrait(first,signal), { message:'tooLarge' });
    state.request = () => body();
    await assert.rejects(loadPortrait(first,signal), { message:'tooLarge' });
    assert.equal(cancelled,2);
    state.request = () => new Response(Uint8Array.from([1,2,3]),{ headers:{'content-type':'image/png'} });
    const blob = await loadPortrait(first,signal);
    assert.equal(blob.type,'image/png');
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())],[1,2,3]);
});

test('read cancellation releases the caller even if a host promise never settles', async () => {
    const control = new AbortController();
    const pending = boundedRead(control, () => new Promise(() => {}));
    control.abort();
    await assert.rejects(pending, { message:'cancel' });
    await assert.rejects(boundedRead(control, async () => assert.fail('stale task')), { message:'cancel' });
    assert.equal(await boundedRead(new AbortController(),async () => 'ok'),'ok');
});

test('read timeout aborts fetch operations and clears its timer on both fast and slow paths', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const slow = new AbortController();
    const pending = boundedRead(slow, () => new Promise(() => {}));
    t.mock.timers.tick(30001);
    await assert.rejects(pending, {message:'readTimeout'});
    assert.equal(slow.signal.aborted,true);
    const completed = new AbortController();
    await boundedRead(completed,async () => 1);
    t.mock.timers.tick(30001);
    assert.equal(completed.signal.aborted,false);
});

test('saving a filtered existing persona preserves its search, stars, tag intersection and page', async t => {
    const { host, on } = setup(t);
    const { Library, draft } = await import('../dist/library.js');
    const { textReader } = await import('../dist/views.js');
    const desc = host.powerUserSettings.persona_descriptions[first];
    desc.description = 'a\r\nb';
    const item = list()[0];
    const form = draft(item);
    form.user.body = textReader(form.user.body)('a\nb');
    form.user.title = 'Updated';
    on('update', args => {
        assert.deepEqual(args, { persona: first, title: 'Updated' });
        desc.title = args.title;
        return first;
    });
    let pending, painted;
    const app = {
        form, task(action) { pending = action(); }, items: [item], dirty: true, abort: new AbortController(),
        filter: 'Alex', starred: true, tagFilter: ['Blue', 'Sea'], page: 2,
        releasePhoto() {}, draw(...args) { painted = args; }, tr: s => s, note() {},
    };
    Library.prototype.save.call(app, false);
    await pending;
    assert.deepEqual(painted, [true, first]);
    assert.deepEqual([app.filter, app.starred, app.tagFilter, app.page], ['Alex', true, ['Blue', 'Sea'], 2]);
    assert.equal(app.form.user.title, 'Updated');
    assert.equal(app.form.user.body, 'a\r\nb');
    assert.equal(app.dirty, false);
});

test('a confirmed book write survives a failed refresh, retry only refreshes and binds once', async t => {
    const { host, state, events, on, requests } = setup(t);
    const { Library } = await import('../dist/library.js');
    const book = normalizeBook(lore, 'Fallback');
    const saved = [];
    let refreshes = 0;
    host.updateWorldInfoList = async () => {
        if (++refreshes > 1) state.books = [...saved];
    };
    state.request = async (url, init) => {
        if (url === '/api/settings/get') return Response.json({world_names:[...saved]});
        assert.equal(url, '/api/worldinfo/edit');
        saved.push(JSON.parse(init.body).name);
        return Response.json({ ok:true });
    };
    const item = list()[0];
    on('update', args => {
        host.powerUserSettings.persona_descriptions[first].lorebook = args.lorebook;
        return first;
    });
    let pending;
    const app = {
        task(action){ pending = action() }, items:[item], dirty:true, abort:new AbortController(),
        form:{ id:first, user:{ ...item.user }, world:item.world, photo:null, book, embed:true },
        updateEditor(){}, releasePhoto(){}, draw(){}, tr:s=>s, note(){},
    };
    Library.prototype.save.call(app,false);
    await assert.rejects(pending,{message:'bookRefresh'});
    assert.equal(app.form.pendingWorld, book.name);
    assert.equal(app.form.embed,false);
    assert.equal(app.dirty,true);
    assert.equal(events.length,0);
    Library.prototype.save.call(app,false);
    await pending;
    assert.deepEqual(saved,[book.name]);
    assert.deepEqual(requests.map(x=>x.url),['/api/settings/get','/api/worldinfo/edit']);
    assert.equal(events.length,1);
    assert.equal(app.form.world,book.name);
    assert.equal(app.dirty,false);
});

test('an empty host book is distinguished from a missing file without probing ordinary books', async t => {
    const { host, state, requests } = setup(t);
    state.books = ['Library'];
    const normal = await readBook('Library');
    assert.ok(normal.entries.length);
    assert.equal(requests.length, 0);
    host.loadWorldInfo = async () => ({ entries: {} });
    let names = ['Library'];
    state.request = () => Response.json({ world_names: names });
    assert.equal((await readBook('Library')).entries.length, 0);
    names = [];
    await assert.rejects(readBook('Library'), { message: 'missingBook' });
    state.request = () => new Response(null, { status: 503 });
    await assert.rejects(readBook('Library'), { message: 'missingBook' });
    delete host.getRequestHeaders;
    assert.equal((await readBook('Library')).entries.length, 0);
    assert.deepEqual(requests.map(r => r.url), Array(3).fill('/api/settings/get'));
});

test('the extra check for an empty book observes cancellation before returning the result', async t => {
    const { host, state, requests } = setup(t);
    state.books = ['Library'];
    host.loadWorldInfo = async () => ({ entries: {} });
    const control = new AbortController();
    state.request = () => {
        control.abort();
        return Response.json({ world_names: ['Library'] });
    };
    await assert.rejects(readBook('Library', control.signal), { message: 'cancel' });
    assert.equal(requests[0].init.signal, control.signal);
});

test('cancelled book reads skip late normalization and withdrawn bindings stop export', async t => {
    const { host, state } = setup(t);
    state.books=['Library'];
    assert.equal(stillBound(first,'Library'),true);
    let touches=0, finish;
    host.loadWorldInfo=()=>new Promise(resolve=>{finish=resolve});
    const control=new AbortController();
    const result=readBook('Library',control.signal);
    control.abort();
    finish({entries:[{get content(){touches++;return 'unneeded'}}]});
    await assert.rejects(result,{message:'cancel'});
    assert.equal(touches,0);
    state.books=[];
    assert.equal(stillBound(first,'Library'),false);
    state.books=['Library'];
    host.powerUserSettings.persona_descriptions[first].lorebook='Other';
    assert.equal(stillBound(first,'Library'),false);
});
