import test from 'node:test';
import assert from 'node:assert/strict';
import {
    activate, bindNewBook, bookTicket, confirmBook, current, duplicate, linkFlags, links, list, loadPortrait, portrait,
    readBook, refreshConverted, remove, stillBound, storePerson, toggleLock, viewPrefs, remember, setSort, fileSegment,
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

test('shared tag validation preserves each spelling, note, order and edit boundary', t => {
    const emoji = '🐈'.repeat(100);
    const { info } = setupInfo(t, {
        [first]: { tags: ['Café', 'Alpha', emoji, '字', 'ß'], notes: '一' },
        [second]: { tags: ['ALPHA', 'Alpha', 'Cafe\u0301', 'Café', ' 字 ', emoji, 'SS', 'ß'], notes: '二' },
    });
    const [a, b] = list();
    assert.deepEqual(a.user.tags, ['Café', 'Alpha', emoji, '字', 'ß']);
    assert.deepEqual(b.user.tags, ['ALPHA', 'Café', '字', emoji, 'SS']);
    assert.equal(b.user.notes, '二');
    assert.equal(b.invalid, undefined);
    a.user.tags.length = 0;
    assert.equal(info()[first].tags.length, 5);
    assert.equal(b.user.tags.length, 5);
    info()[second].tags.splice(0, 2, '改名');
    assert.equal(list()[1].user.tags[0], '改名');
});

test('a validated tag cannot excuse invisible controls or a 129th distinct tag on a later card', t => {
    const tags = Array.from({ length: 128 }, (_, i) => '标签' + i);
    const { info } = setupInfo(t, {
        [first]: { tags: ['多的', '🦊', 'ok'] },
        [second]: { tags: ['ok\n', '\t🦊', 'ok', '🦊'] },
    });
    const [a, b] = list();
    assert.equal(a.invalid, undefined);
    assert.equal(b.invalid, true);
    assert.deepEqual(b.user.tags, ['ok', '🦊']);
    info()[second].tags = [...tags, '多的'];
    const current = list()[1];
    assert.equal(current.invalid, true);
    assert.deepEqual(current.user.tags, tags);
    info()[second].tags = [...tags, '标签0'];
    assert.equal(list()[1].invalid, undefined);
});

test('high-cardinality tag libraries keep the same Unicode folding past the cache limit', t => {
    const { info, host } = setupInfo(t);
    const { personas, persona_descriptions } = host.powerUserSettings;
    const shared = ['α', 'Α', 'ω', 'Å', 'Å', '🧑‍🎨', '𐐨', '𐐀', 'ǰ', 'J\u030c', 'i\u0307', 'İ', 'ﬃ', 'Ffi'];
    const expected = ['α', 'ω', 'Å', '🧑‍🎨', '𐐨', 'ǰ', 'i\u0307', 'ﬃ'];
    for (let i = 0; i < 10; i++) {
        const id = i + '.png';
        personas[id] = 'Name ' + i;
        persona_descriptions[id] = {};
        info()[id] = { tags: [...Array.from({ length: 96 }, (_, j) => i + '-' + j), ...shared] };
    }
    for (const item of list().slice(2)) {
        assert.equal(item.invalid, undefined);
        assert.deepEqual(item.user.tags.slice(96), expected);
    }
});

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
    await assert.rejects(storePerson(first, item.user, item.world, null), { message: 'avatarCollision' });
    await assert.rejects(remove(first), { message: 'avatarCollision' });
    await assert.rejects(duplicate(first), { message: 'avatarCollision' });
    await assert.rejects(activate(first), { message: 'avatarCollision' });
    assert.equal(calls.length, 4);
    assert.ok(calls.every(c => c.name === 'get' && c.args.persona === first && c.args.field === 'avatar'));
    assert.equal(host.powerUserSettings.persona_descriptions[first].description, 'One');
    host.powerUserSettings.personas[second] = 'Other';
    await assert.rejects(activate(first), { message: 'missing' });
    assert.ok(calls.every(c => c.name === 'get'));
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

test('native conversion refreshes the active book and position only if the new body still matches', async t => {
    const { host, state } = setup(t);
    const p = host.powerUserSettings;
    Object.assign(p, { persona_description_lorebook: 'Library', persona_description_position: 4,
        persona_description_depth: 7, persona_description_role: 1, persona_description: 'Two' });
    await refreshConverted(second);
    assert.equal(p.persona_description_lorebook, 'Library');
    state.active = second;
    p.persona_description = 'later edit';
    await refreshConverted(second);
    assert.equal(p.persona_description_lorebook, 'Library');
    p.persona_description = 'Two';
    await refreshConverted(second);
    assert.deepEqual([p.persona_description_lorebook, p.persona_description_position,
        p.persona_description_depth, p.persona_description_role], ['', 0, 2, 0]);
});

test('partial deletion never marks persona-get fallback as active until a real selection', async t => {
    const { host, state, on } = setupInfo(t);
    on('delete', () => {
        delete host.powerUserSettings.personas[first];
        on('get', args => args.persona ?? second);
        throw new Error('refresh interrupted');
    });
    on('set', (_, id) => { state.active = id; });
    assert.equal(await remove(first), true);
    assert.equal(await current(), '');
    assert.equal(state.active, first);
    await activate(second);
    assert.equal(state.active, second);
    assert.equal(await current(), second);
});

test('a successful delete with no successor does not mistake the first new profile for a real switch', async t => {
    const { host, state, on } = setupInfo(t);
    const people = host.powerUserSettings.personas;
    delete people[second];
    on('get', args => args.persona ?? (people[state.active] ? state.active : Object.keys(people)[0] ?? ''));
    on('delete', () => { delete people[first]; return 'true'; });
    assert.equal(await remove(first), true);
    people[second] = 'Alex';
    assert.equal(await current(), '');
    await assert.rejects(toggleLock(second, 'chat'), /missing/);
    assert.equal(state.active, first);
    on('set', (_, id) => { state.active = id; });
    await activate(second);
    assert.equal(await current(), second);
});

test('a different owner occupying the ID when deletion finishes is not mistaken for cancellation', async t => {
    const { host, on } = setupInfo(t);
    const p = host.powerUserSettings;
    on('delete', () => {
        p.personas[first] = '新姓名';
        p.persona_descriptions[first] = { description:'新内容' };
        return 'true';
    });
    assert.equal(await remove(first), false);
    assert.equal(await current(), '');
    await assert.rejects(toggleLock(first,'chat'), /missing/);
});

for (const change of ['owner', 'record', 'after confirmation']) {
    test('delete does not follow a changed account or a replaced ID: ' + change, async t => {
        const { host, on, calls } = setupInfo(t);
        const original = host.powerUserSettings;
        on('get', args => {
            if (args.persona && change === 'owner') host.powerUserSettings = structuredClone(original);
            if (args.persona && change === 'record') original.persona_descriptions[second] = { description: 'replacement' };
            return args.persona ?? first;
        });
        on('delete', () => {
            delete original.personas[second];
            host.accountStorage = {};
            return 'true';
        });
        await assert.rejects(remove(second), /staleAction/);
        assert.equal(calls.filter(c => c.name === 'delete').length, change === 'after confirmation' ? 1 : 0);
        assert.deepEqual(host.extensionSettings.personaManager.favorites, [second]);
    });
}

test('cancelling or failing a delete leaves the original persona usable', async t => {
    const { state, on } = setupInfo(t);
    state.request = () => new Response('ok');
    on('delete', () => 'false');
    assert.equal(await remove(first), false);
    assert.equal(await current(), first);
    on('delete', () => { throw new Error('offline'); });
    await assert.rejects(remove(first), /offline/);
    assert.equal(await current(), first);
});

test('an interrupted duplicate adopts its single synchronous record and keeps the notes and avatar for retry', async t => {
    const { host, state, on, info } = setupInfo(t, { [first]: { notes: 'keep me' } });
    const copy = 'copy.png', db = host.powerUserSettings;
    state.request = () => new Response('avatar');
    on('duplicate', () => {
        db.personas[copy] = db.personas[first];
        db.persona_descriptions[copy] = { ...db.persona_descriptions[first], connections: [] };
        throw new Error('avatar lost');
    });
    const receipt = {};
    assert.equal(await duplicate(first, receipt), copy);
    assert.equal(await receipt.photo.text(), 'avatar');
    assert.equal(receipt.lateFailure, true);
    assert.deepEqual(info()[copy], info()[first]);
    on('duplicate', () => {
        db.personas['other.png'] = 'Unrelated';
        throw new Error('failed');
    });
    await assert.rejects(duplicate(first, {}), /failed/);
    assert.ok(!info()['other.png']);
});

test('temporary-persona notice follows native descriptor order after a rename conflict', t => {
    const { host } = setup(t);
    const settings = host.powerUserSettings;
    const records = settings.persona_descriptions;
    records[second].connections = structuredClone(records[first].connections);
    settings.persona_descriptions = { [second]: records[second], [first]: records[first] };
    assert.equal(links(second).temporary, false);
    assert.equal(links(first).temporary, true);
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
        assert.equal(value, host.chatMetadata.persona ? 'off' : 'on');
        host.chatMetadata.persona = host.chatMetadata.persona ? undefined : first;
    });
    await toggleLock(first, 'chat');
    assert.equal(links(first).flags.chat, true);
    await toggleLock(first, 'chat');
    assert.equal(links(first).flags.chat, false);
});

test('a stale action cannot reverse a late lock, change a different chat or target a new group', async t => {
    const { host, on, calls } = setup(t);
    let saved = 0;
    host.saveMetadata = async () => { saved++; };
    on('lock', (_, value) => { assert.equal(value, 'on'); host.chatMetadata.persona = first; });
    const menu = links(first);
    host.chatMetadata.persona = first;
    await assert.rejects(toggleLock(first, 'chat', menu), /staleAction/);
    delete host.chatMetadata.persona;
    host.groupId = 'g2';
    await assert.rejects(toggleLock(first, 'chat', menu), /staleAction/);
    await assert.rejects(toggleLock(first, 'character', menu), /staleAction/);
    host.groupId = null;
    host.getCurrentChatId = () => 'chapter two';
    await assert.rejects(toggleLock(first, 'chat', menu), /staleAction/);
    assert.equal(calls.some(c => c.name === 'lock'), false);
    await toggleLock(first, 'chat', links(first));
    assert.equal(saved, 1);
});

test('a single character or group connection wins over the default, after the chat lock', t => {
    const { host } = setup(t);
    host.powerUserSettings.default_persona = second;
    for (const target of [null, 'g2']) {
        host.groupId = target;
        assert.equal(links(first).temporary, false);
        assert.equal(links(second).temporary, true);
    }
    host.chatMetadata.persona = second;
    assert.equal(links(first).temporary, true);
    assert.equal(links(second).temporary, false);
});

test('layout, page size and sorting never enqueue a host save or trigger the native avatar refresh', t => {
    const { host, saves } = setupInfo(t);
    const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const map = new Map();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: key => map.get(key), setItem: (key, value) => map.set(key, value),
    } });
    t.after(() => prev ? Object.defineProperty(globalThis, 'localStorage', prev) : delete globalThis.localStorage);
    remember({ grid: false });
    remember({ perPage: 50 });
    setSort('desc');
    assert.deepEqual(viewPrefs(), { grid: false, perPage: 50, order: 'desc' });
    assert.equal(host.extensionSettings.personaManager.grid, true);
    assert.equal(saves(), 0);
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('disabled'); } });
    setSort('asc');
    assert.deepEqual(viewPrefs(), {});
    assert.equal(saves(), 0);
});

test('an untouched over-limit field is not rewritten from its truncated display value', async t => {
    const notes = 'x'.repeat(256001), tags = Array.from({ length: 129 }, (_, i) => 't' + i);
    const { info } = setupInfo(t, { [first]: { notes }, [second]: { tags } });
    const [a, b] = list();
    await storePerson(first, { ...a.user, tags: ['ok'] }, a.world, null, a);
    await storePerson(second, { ...b.user, notes: 'ok' }, b.world, null, b);
    assert.deepEqual(info()[first], { notes, tags: ['ok'] });
    assert.deepEqual(info()[second], { notes: 'ok', tags });
    assert.ok(list().every(i => i.invalid));
});

test('padded names and out-of-range native placement can be repaired to the displayed defaults', async t => {
    const { host, on, calls } = setup(t);
    host.powerUserSettings.personas[first] = ' Alex ';
    const desc = host.powerUserSettings.persona_descriptions[first];
    desc.depth = 10000;
    desc.role = 1.5;
    const old = list()[0];
    assert.deepEqual([old.user.depth, old.user.role, old.invalid], [10000, 1.5, true]);
    on('update', () => first);
    await storePerson(first, { ...old.user, title: 'Edited' }, old.world, null, old);
    assert.deepEqual(calls.at(-1).args, { persona: first, title: 'Edited' });
    await storePerson(first, { ...old.user, name: 'Alex', depth: 2, role: 0 }, old.world, null, old);
    assert.deepEqual(calls.at(-1).args, { persona: first, name: 'Alex', descriptionDepth: '2', descriptionRole: '0' });
});

test('percent signs survive both host file decoders while thumbnail queries use one', () => {
    for (const id of ['A%20B.png', '100%.png', '100%25.png', '中文 #1.png', 'A B.png']) {
        assert.equal(decodeURIComponent(decodeURIComponent(fileSegment(id))), id);
        assert.equal(decodeURIComponent(decodeURIComponent(portrait(id).split('/').at(-1))), id);
        assert.equal(new URL(portrait(id, true), 'https://test.invalid').searchParams.get('file'), id);
    }
});

test('unsafe persona-set IDs are rejected before the host can trim and auto-lock another ID', async t => {
    const { host, calls } = setup(t);
    host.powerUserSettings.personas[' ' + second] = 'B';
    await assert.rejects(activate(' ' + second), /avatarIdUnsafe/);
    assert.deepEqual(calls, []);
});

test('a missing avatar receives an explanation and a normal cancelled deletion stays quiet', async t => {
    const { state, on, host } = setup(t);
    on('delete', () => 'false');
    state.request = (path, options) => {
        assert.equal(path, portrait(first));
        assert.equal(options.method, 'HEAD');
        return new Response(null, { status: 404 });
    };
    await assert.rejects(remove(first), /missingAvatar/);
    assert.equal(host.powerUserSettings.personas[first], 'Alex');
    state.request = () => new Response(null);
    assert.equal(await remove(first), false);
});

test('new lorebooks refresh names and save an independent copy before announcing the link', async t => {
    const { host, state, requests, events } = setup(t);
    const book = normalizeBook(lore, 'Fallback');
    let refreshes = 0, stored;
    host.updateWorldInfoList = async () => { refreshes++; };
    state.request = async (url, init) => {
        if (url === '/api/settings/get') {
            assert.equal(init.mode, 'same-origin');
            assert.equal(init.redirect, 'error');
            state.books = [book.name, book.name + ' (2)'];
            return Response.json({ world_names: state.books });
        }
        const { name, data } = JSON.parse(init.body);
        if (url === '/api/worldinfo/get') {
            assert.equal(name, stored.converted);
            return Response.json(stored);
        }
        assert.equal(url, '/api/worldinfo/edit');
        assert.equal(init.method, 'POST');
        assert.equal(init.mode, 'same-origin');
        assert.equal(init.redirect, 'error');
        assert.deepEqual(init.headers, host.getRequestHeaders());
        assert.ok(name.startsWith(book.name + ' · PM-'));
        assert.match(name, /PM-[a-f0-9]{10}$/);
        stored = data;
        assert.equal(data.converted, name);
        assert.deepEqual(data.entries, book.entries.map(e => ({ ...e, uid: e.id, characterFilter: [] })));
        assert.equal(book.entries.some(e => 'characterFilter' in e || 'uid' in e), false);
        assert.equal(events.length, 0);
        state.books.push(name);
        return Response.json({ ok: true });
    };
    const savedName = await bindNewBook(book);
    assert.equal(book.name, lore.name);
    assert.equal(savedName, stored.converted);
    assert.equal(refreshes, 1);
    assert.equal(requests.length, 3);
    assert.deepEqual(events, [['bookSaved', savedName, JSON.parse(requests[1].init.body).data]]);
    const linked = await readBook(savedName);
    assert.equal(linked.name, savedName);
    assert.equal(linked.entries[0].content, stored.entries[0].content);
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
        if (url === '/api/worldinfo/get') return Response.json(stored);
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
    assert.equal(requests.filter(r => r.url === '/api/worldinfo/edit').length, failures.length);
    assert.equal(requests.filter(r => r.url === '/api/worldinfo/get').length, failures.length - 1);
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
    const { Library, draft } = await import('../dist/library.js');
    const book = normalizeBook(lore, 'Fallback');
    const saved = [];
    let refreshes = 0, stored;
    host.updateWorldInfoList = async () => {
        if (++refreshes > 1) state.books = [...saved];
    };
    state.request = async (url, init) => {
        if (url === '/api/settings/get') return Response.json({world_names:[...saved]});
        if (url === '/api/worldinfo/get') return Response.json(stored);
        assert.equal(url, '/api/worldinfo/edit');
        stored = JSON.parse(init.body).data;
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
        form:{ ...draft(item), book, embed:true, source: { book }, swap: true },
        updateEditor(){}, releasePhoto(){}, draw(){}, tr:s=>s, note(){},
    };
    Library.prototype.save.call(app,false);
    await assert.rejects(pending,{message:'bookRefresh'});
    assert.equal(app.form.pendingWorld.name, saved[0]);
    assert.equal(app.form.swapLocked, true);
    assert.equal(app.form.embed,false);
    assert.equal(app.dirty,true);
    assert.equal(events.length,0);
    Library.prototype.save.call(app,false);
    await pending;
    assert.equal(saved.length,1);
    assert.deepEqual(requests.map(x=>x.url),['/api/settings/get','/api/worldinfo/edit','/api/worldinfo/get','/api/worldinfo/get']);
    assert.equal(events.length,1);
    assert.equal(app.form.world,saved[0]);
    assert.equal(app.dirty,false);
});

test('a second book preview cannot bypass the first write, its content check or its orientation lock', async t => {
    const { host, state, calls, on } = setup(t);
    const { Library, draft } = await import('../dist/library.js');
    const item = list()[0], book = normalizeBook(lore, 'A');
    const app = {
        form: { ...draft(item), book, source: { book }, embed: true, swap: true },
        task(fn) { this.run = fn(); }, read: fn => fn(new AbortController().signal), updateEditor() {},
        items: [item], abort: new AbortController(), dirty: true, releasePhoto() {}, draw() {}, note() {}, tr: key => key,
    };
    let data, writes = 0;
    state.request = (url, init) => {
        if (url === '/api/settings/get') return Response.json({ world_names: state.books });
        if (url === '/api/worldinfo/get') throw new TypeError('interrupted after list');
        assert.equal(url, '/api/worldinfo/edit');
        const row = JSON.parse(init.body);
        writes++;
        state.books.push(row.name);
        data = row.data;
        return Response.json({ ok: true });
    };
    on('update', args => {
        host.powerUserSettings.persona_descriptions[first].lorebook = args.lorebook;
        return first;
    });
    Library.prototype.save.call(app, false);
    await assert.rejects(app.run, /bookReadback/);
    const ticket = app.form.pendingWorld;
    assert.equal(ticket.expected, JSON.stringify(data));
    Library.prototype.openBook.call(app, new File([JSON.stringify({ ...lore, name: 'B' })], 'B.json'));
    await app.run;
    assert.notEqual(Library.prototype.suggestedName.call(app, []), ticket.name);
    app.form.embed = false;
    assert.equal(app.form.pendingWorld, ticket);
    assert.equal(app.form.swapLocked, true);
    state.request = () => Response.json({ entries: {} });
    Library.prototype.save.call(app, false);
    await assert.rejects(app.run, /bookConflict/);
    assert.equal(calls.filter(x => x.name === 'update').length, 0);
    assert.equal(app.dirty, true);
    assert.equal(app.form.swap, true);
    state.request = () => Response.json(data);
    Library.prototype.save.call(app, false);
    await app.run;
    assert.equal(app.form.world, ticket.name);
    assert.equal(app.dirty, false);
    assert.equal(writes, 1);
});

test('a stuck world list times out independently of the content check', async t => {
    const { host, requests } = setup(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    host.updateWorldInfoList = () => new Promise(() => {});
    const rejected = assert.rejects(confirmBook(bookTicket('Atlas')), /bookRefresh/);
    t.mock.timers.tick(30000);
    await rejected;
    assert.equal(requests.length, 0);
});

test('a pending book must still match after uploads, event listeners and native target lookup', async t => {
    const { state, calls, on, events } = setup(t);
    const original = list()[0], stored = { entries: { 1: { content: 'ours' } } };
    const ticket = { name: 'A', expected: JSON.stringify(stored) };
    state.books = ['A'];
    state.request = () => Response.json(stored);
    await confirmBook(ticket);
    on('get', () => {
        stored.entries[1].content = 'external';
        return first;
    });
    await assert.rejects(storePerson(first, original.user, 'A', null, original, {}, ticket), /bookConflict/);
    state.request = () => { throw new TypeError('offline'); };
    await assert.rejects(storePerson(null, original.user, 'A', null, undefined, {}, ticket), /bookReadback/);
    assert.equal(events.length, 1);
    assert.deepEqual(calls.map(x => x.name), ['get']);
});

test('both final book reads must leave the avatar target unambiguous, including after a rename', async t => {
    const { host, state, on, calls } = setup(t);
    const original = list()[0], stored = { entries: { 1: { content: 'stable' } } };
    const ticket = { name: 'A', expected: JSON.stringify(stored) };
    state.books = ['A'];
    host.eventTypes.PERSONA_RENAMED = 'renamed';
    host.powerUserSettings.personas[second] = first;
    on('get', () => state.active);
    on('update', args => {
        assert.equal(state.active, first);
        assert.deepEqual(args, { persona: first, name: 'Renamed' });
        host.powerUserSettings.personas[first] = args.name;
        return first;
    });
    for (const stage of ['first', 'afterName', 'directory']) {
        state.active = first;
        host.powerUserSettings.personas[first] = original.user.name;
        calls.length = 0;
        let reads = 0;
        state.request = url => {
            if (++reads === (stage === 'afterName' ? 2 : 1)) state.active = second;
            return Response.json(url === '/api/settings/get' ? { world_names: state.books } : stored);
        };
        const user = { ...original.user, name: 'Renamed', body: 'my changes' };
        await assert.rejects(storePerson(first, user, 'A', null, original, {}, stage === 'directory' ? undefined : ticket),
            { message: 'avatarCollision' });
        assert.equal(calls.filter(x => x.name === 'update').length, stage === 'first' ? 0 : 1);
        assert.equal(host.powerUserSettings.persona_descriptions[second].description, 'Two');
        assert.equal(host.powerUserSettings.persona_descriptions[second].lorebook, '');
    }
});

test('a rename cannot restore a shared edit that another writer just reverted', async t => {
    const { host, info, on } = setupInfo(t, { [first]: { notes: 'old' } });
    const details = host.powerUserSettings.persona_descriptions[first];
    host.eventTypes.PERSONA_RENAMED = 'renamed';
    for (const key of ['description', 'notes', 'tags']) {
        host.powerUserSettings.personas[first] = 'Alex';
        const base = list()[0], user = { ...base.user, name: 'New', title: 'Edited' };
        const entry = key === 'description' ? details : info()[first];
        const prior = entry[key], value = key === 'tags' ? ['shared'] : 'shared';
        entry[key] = value;
        user[key === 'description' ? 'body' : key] = value;
        on('update', args => {
            assert.deepEqual(args, { persona: first, name: 'New' });
            host.powerUserSettings.personas[first] = args.name;
            if (prior === undefined) delete entry[key];
            else entry[key] = prior;
            return first;
        });
        await assert.rejects(storePerson(first, user, base.world, null, base), /conflict/);
        assert.deepEqual(entry[key], prior);
        assert.equal(details.title, 'First');
    }
});

test('legacy personas with only a name get native defaults on explicit writes and keep their own extras', async t => {
    const { host } = setupInfo(t);
    const { reconcileOwners, pendingExtras } = await import('../dist/connections.js');
    const { favoriteIds } = await import('../dist/host.js');
    const rows = host.powerUserSettings.persona_descriptions;
    for (const id of ['user-default.png', 'other.png']) {
        host.powerUserSettings.personas[id] = 'From JSON';
        const original = list().find(item => item.id === id);
        assert(!Object.hasOwn(rows, id));
        await storePerson(id, { ...original.user, notes: 'mine', tags: ['new'] }, '', null, original);
        remember({ favorites: [...favoriteIds(), id] }, id);
        const { pmxIdentity, ...rest } = rows[id];
        assert.match(pmxIdentity, /^[a-f0-9]{24}$/);
        assert.deepEqual(rest, { description: '', title: '', lorebook: '', connections: [], depth: 2, role: 0, position: 0 });
        reconcileOwners(host);
        const owner = list().find(item => item.id === id);
        assert(favoriteIds().includes(id));
        assert.equal(owner.user.notes, 'mine');
        assert.deepEqual(owner.user.tags, ['new']);
        assert.deepEqual(pendingExtras(host), []);
    }
});

test('a name-only draft cannot transfer its picture or notes to a new descriptor at the same ID', async t => {
    const { host, calls, saves } = setupInfo(t);
    const { getItem, replaced } = await import('../dist/host.js');
    const { Library, draft } = await import('../dist/library.js');
    const rows = host.powerUserSettings.persona_descriptions;
    delete rows[first];
    const before = getItem(first), original = list()[0], f = draft(original);
    const photo = f.photo = new Blob(['portrait']);
    f.user.notes = 'old draft';
    assert.equal(replaced(original), false);
    const waiting = storePerson(first, f.user, '', null, before);
    rows[first] = { description: 'converted character' };
    await assert.rejects(waiting, /conflict/);
    assert.equal(replaced(original), true);
    const app = { form: f, dirty: true, task(fn) { this.run = fn(); } };
    for (let i = 0; i < 2; i++) {
        Library.prototype.save.call(app, false);
        await assert.rejects(app.run, /conflict/);
        assert.equal(f.photo, photo);
        assert.equal(f.user.notes, 'old draft');
        assert.equal(app.dirty, true);
    }
    assert.equal(calls.filter(c => c.name !== 'get').length, 0);
    assert.equal(saves(), 0);
    assert.deepEqual(rows[first], { description: 'converted character' });
    assert.equal(getItem(first).user.notes, undefined);
});

test('a name-only persona accepts its own first save of notes, tags, native fields and a split rename', async t => {
    const { host, on, calls } = setupInfo(t);
    const { replaced } = await import('../dist/host.js');
    const { Library, draft } = await import('../dist/library.js');
    const { personas, persona_descriptions: rows } = host.powerUserSettings;
    host.eventTypes.PERSONA_RENAMED = 'rename';
    host.eventTypes.PERSONA_UPDATED = 'update';
    on('update', args => {
        assert.equal(args.persona, first);
        if (args.name) personas[first] = args.name;
        if (args.description) rows[first].description = args.description;
        return first;
    });
    for (const patch of [{ notes: 'note' }, { tags: ['tag'] }, { body: 'body' }, { name: 'New', body: 'text', notes: 'combined' }]) {
        host.extensionSettings.personaManager = {};
        delete rows[first];
        const original = list()[0], form = draft(original);
        Object.assign(form.user, patch);
        const app = { form, dirty: true, task(fn) { this.run = fn(); }, draw() {}, releasePhoto() {},
            tr: key => key, note() {}, abort: new AbortController() };
        const count = calls.length;
        Library.prototype.save.call(app, false);
        await app.run;
        assert.equal(app.dirty, false);
        assert.deepEqual(app.form.user, form.user);
        assert.equal(replaced(original), false);
        assert.equal(calls.slice(count).filter(c => c.name === 'update').length, patch.name ? 2 : patch.body ? 1 : 0);
        assert.equal(rows[first].description, patch.body ?? '');
        if (patch.notes || patch.tags) assert.match(rows[first].pmxIdentity, /^[a-f0-9]{24}$/);
        rows[first] = { ...rows[first] };
        assert.equal(replaced(original), true);
    }
});

test('switching or saving during native restore leaves the description slot free and the draft intact', async t => {
    const { host, state, on, calls, info, saves, requests } = setupInfo(t);
    const { Library, draft } = await import('../dist/library.js');
    const input = { files: [{ size: 9 * 1024 * 1024, text: assert.fail }] };
    const previous = globalThis.document;
    globalThis.document = { querySelector: selector => selector === '#personas_restore_input' ? input : null };
    t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
    const rows = host.powerUserSettings.persona_descriptions;
    const full = rows[first];
    delete rows[first];
    const [partial, other] = list();
    host.eventTypes.PERSONA_RENAMED = 'rename';
    state.active = second;
    on('set', (_, id) => { state.active = id; });
    await assert.rejects(activate(first), /restorePending/);
    await assert.rejects(duplicate(first), /restorePending/);
    await assert.rejects(remove(first), /restorePending/);
    const { buildBackup } = await import('../dist/backup.js');
    await assert.rejects(buildBackup(new AbortController().signal, assert.fail), /restorePending/);
    for (const edit of [{ notes: 'draft' }, { tags: ['tag'] }, { name: 'New', body: 'body' }]) {
        await assert.rejects(storePerson(first, { ...partial.user, ...edit }, '', null, partial), /restorePending/);
    }
    const form = draft(partial);
    form.user.notes = 'draft';
    form.book = normalizeBook(lore, 'New book');
    form.embed = true;
    const editor = { form, dirty: true, task(run) { this.run = run(); } };
    Library.prototype.save.call(editor, true);
    await assert.rejects(editor.run, /restorePending/);
    assert.ok(editor.dirty);
    assert.equal(form.user.notes, 'draft');
    assert.equal(requests.length, 0);
    assert.equal(saves(), 0);
    assert.ok(calls.every(call => call.name === 'get'));
    assert.deepEqual(info(), {});
    assert.ok(!Object.hasOwn(rows, first));

    await activate(second);
    await storePerson(second, { ...other.user, notes: 'unrelated' }, '', null, other);
    assert.equal(info()[second].notes, 'unrelated');
    if (!(first in rows)) rows[first] = full;
    await activate(first);
    assert.equal(state.active, first);
    assert.equal(list()[0].user.body, full.description);
    await assert.rejects(storePerson(first, form.user, '', null, partial), /conflict/);

    input.files = [];
    host.powerUserSettings.personas['old.png'] = 'Legacy';
    const legacy = list().at(-1);
    await storePerson(legacy.id, { ...legacy.user, notes: 'mine' }, '', null, legacy);
    assert.equal(info()[legacy.id].notes, 'mine');
});

test('a favorite never claims the missing descriptor between the native name and description passes', async t => {
    const { host, saves } = setupInfo(t);
    const { favoriteIds, forgetFavorite } = await import('../dist/host.js');
    const db = host.powerUserSettings;
    for (const id of ['user-default.png', 'star.png', 'Sea (Persona).png']) {
        db.personas[id] = 'River';
        const count = saves();
        for (let attempt = 0; attempt < 2; attempt++) {
            assert.throws(() => remember({ favorites: [...favoriteIds(), id] }, id), /favoritePending/);
            forgetFavorite(id);
            assert.equal(Object.hasOwn(db.persona_descriptions, id), false);
            assert.deepEqual(favoriteIds(), [second]);
            assert.equal(saves(), count);
        }
        const full = { description: 'river text', title: 'port', depth: 6, position: 2, role: 1, lorebook: 'Atlas',
            connections: [{ type: 'character', id: 'Sea.png' }] };
        if (!(id in db.persona_descriptions)) db.persona_descriptions[id] = structuredClone(full);
        remember({ favorites: [...favoriteIds(), id] }, id);
        assert.deepEqual(favoriteIds(), [second, id]);
        forgetFavorite(id);
        assert.deepEqual(db.persona_descriptions[id], full);
    }
});

test('a split rename that loses its reply advances only the name on the same record', async t => {
    const { host, on, calls } = setupInfo(t);
    const { Library, draft, draftChanged } = await import('../dist/library.js');
    const db = host.powerUserSettings;
    host.eventTypes.PERSONA_RENAMED = 'renamed';
    host.eventTypes.PERSONA_UPDATED = 'updated';
    for (const retry of ['Alex', 'Second rename', 'First rename', 'reset all', 'body conflict', 'replacement']) {
        db.personas[first] = 'Alex';
        const row = db.persona_descriptions[first];
        row.description = 'One';
        row.title = 'First';
        const original = list()[0], f = draft(original);
        Object.assign(f.user, { name: 'First rename', body: 'Local' });
        const app = { form: f, items: list(), dirty: true, task(fn) { this.run = fn(); }, draw() {}, releasePhoto() {},
            tr: key => key, note() {}, abort: new AbortController() };
        let fail = true;
        on('update', args => {
            if (args.name) db.personas[first] = args.name;
            if (args.description) row.description = args.description;
            if (fail) {
                fail = false;
                row.title = 'Independent';
                if (retry === 'replacement') db.persona_descriptions[first] = { ...row };
                if (retry === 'body conflict') row.description = 'External';
                throw new TypeError('lost reply');
            }
            return first;
        });
        Library.prototype.save.call(app, false);
        await assert.rejects(app.run, retry === 'replacement' ? /conflict/ : /lost reply/);
        assert.equal(original.user.name, 'Alex');
        assert.equal(f.user.body, 'Local');
        assert.deepEqual(f.base.user, { ...original.user, name: retry === 'replacement' ? 'Alex' : 'First rename' });
        f.user.name = retry === 'reset all' ? 'Alex' : retry;
        if (retry === 'reset all') f.user.body = original.user.body;
        if (retry === 'body conflict' || retry === 'replacement') f.user.name = 'First rename';
        assert.equal(draftChanged(f), true);
        const count = calls.filter(c => c.name === 'update').length;
        Library.prototype.save.call(app, false);
        if (retry === 'body conflict' || retry === 'replacement') {
            await assert.rejects(app.run, /conflict/);
            assert.equal(calls.filter(c => c.name === 'update').length, count);
            assert.equal(app.dirty, true);
        } else {
            await app.run;
            assert.equal(db.personas[first], f.user.name);
            assert.equal(row.description, f.user.body);
            assert.equal(row.title, 'Independent');
            assert.equal(app.dirty, false);
        }
    }
});

test('a late list failure simultaneous with an extras conflict leaves the baseline and local draft intact', async t => {
    const { host, info, on, calls } = setupInfo(t, { [first]: { notes: 'old', tags: ['old'] } });
    const { Library, draft } = await import('../dist/library.js');
    const base = list()[0], watchers = new Set();
    const app = { form: draft(base), items: [base], dirty: true, task(fn) { this.run = fn(); }, draw() {} };
    Object.assign(app.form.user, { notes: 'local', tags: ['local'], body: 'edited' });
    host.eventTypes.PERSONA_UPDATED = 'updated';
    host.eventSource.on = (_, cb) => watchers.add(cb);
    host.eventSource.removeListener = (_, cb) => watchers.delete(cb);
    on('update', args => {
        host.powerUserSettings.persona_descriptions[first].description = args.description;
        info()[first].notes = 'external';
        for (const watch of watchers) watch(first);
        throw new TypeError('avatar list lost');
    });
    for (let retry = 0; retry < 2; retry++) {
        Library.prototype.save.call(app, false);
        await assert.rejects(app.run, /conflict/);
        assert.equal(app.form.base, base);
        assert.equal(app.form.user.notes, 'local');
        assert.deepEqual(app.form.user.tags, ['local']);
        assert.deepEqual(info()[first], { notes: 'external', tags: ['old'] });
        assert.equal(app.dirty, true);
        assert.equal(watchers.size, 0);
    }
    assert.equal(calls.filter(x => x.name === 'update').length, 1);
});

test('changes arriving after the update event cannot turn an overwritten note into a success receipt', async t => {
    const { host, info, on } = setupInfo(t, { [first]: { notes: 'old' } });
    const watchers = new Set();
    host.eventTypes.PERSONA_UPDATED = 'updated';
    host.eventSource.on = (_, cb) => watchers.add(cb);
    host.eventSource.removeListener = (_, cb) => watchers.delete(cb);
    for (const fail of [false, true]) {
        const base = list()[0], receipt = {};
        const user = { ...base.user, notes: 'our note', body: String(fail) };
        on('update', args => {
            host.powerUserSettings.persona_descriptions[first].description = args.description;
            for (const watch of watchers) watch(first);
            assert.equal(info()[first].notes, user.notes);
            info()[first].notes = 'external ' + fail;
            if (fail) throw new TypeError('list interrupted');
            return first;
        });
        await assert.rejects(storePerson(first, user, base.world, null, base, receipt), /conflict/);
        assert.deepEqual(receipt, {});
        assert.equal(watchers.size, 0);
        assert.equal(info()[first].notes, 'external ' + fail);
    }
});

test('rename callbacks cannot silently lose a same-field edit, disjoint edits and a retry still work', async t => {
    const { host, on, calls } = setup(t);
    const base = list()[0], details = host.powerUserSettings.persona_descriptions[first];
    host.eventTypes.PERSONA_RENAMED = 'renamed';
    on('update', args => {
        if (args.name) {
            host.powerUserSettings.personas[first] = args.name;
            details.description = 'external';
            details.title = 'other edit';
        }
        if (args.description) details.description = args.description;
        return first;
    });
    const user = { ...base.user, name: 'Renamed', body: 'draft' };
    await assert.rejects(storePerson(first, user, base.world, null, base), /conflict/);
    assert.equal(details.description, 'external');
    assert.equal(details.title, 'other edit');
    assert.equal(host.powerUserSettings.personas[first], 'Renamed');
    assert.deepEqual(calls.filter(x => x.name === 'update').map(x => x.args), [{ persona: first, name: 'Renamed' }]);
    details.description = base.user.body;
    await storePerson(first, user, base.world, null, base);
    assert.equal(details.description, 'draft');
    assert.equal(details.title, 'other edit');
    assert.deepEqual(calls.at(-1).args, { persona: first, description: 'draft' });
});

test('success uses the current name even when the user only changed a note', async t => {
    const { host, info } = setupInfo(t);
    const { Library, draft } = await import('../dist/library.js');
    const base = list()[0];
    const app = { form: draft(base), items: [base], dirty: true, abort: new AbortController(), task(fn) { this.run = fn(); },
        draw() {}, releasePhoto() {}, tr: key => key, note(value) { this.message = value; } };
    app.form.user.notes = 'our note';
    host.powerUserSettings.personas[first] = 'Renamed elsewhere';
    Library.prototype.save.call(app, false);
    await app.run;
    assert.equal(app.message, 'saved · Renamed elsewhere');
    assert.equal(info()[first].notes, 'our note');
});

test('simultaneous imports get independent names and sharing a local AI copy never reuses the persona book', async t => {
    const { state } = setup(t);
    const original = normalizeBook(lore, 'Garden');
    const store = new Map();
    const chosen = new Set();
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    state.request = async (url, options) => {
        if (url === '/api/settings/get') return Response.json({ world_names: [] });
        const { name, data } = JSON.parse(options.body);
        if (url === '/api/worldinfo/get') return Response.json(store.get(name));
        chosen.add(name);
        store.set(name, data);
        state.books.push(name);
        return Response.json({ ok:true });
    };
    const left = bookTicket(original.name), right = bookTicket(original.name);
    const ai = bookTicket(left.name, 'AI');
    assert.match(ai.name, / · AI-[a-f0-9]{10}$/);
    assert.ok(!ai.name.includes(' · PM-'));
    assert.notEqual(ai.name, left.name);
    const both = [left, right].map(async (ticket, i) => {
        const edited = structuredClone(original);
        edited.entries[0].content = 'different-' + i;
        await hold;
        return bindNewBook(edited, undefined, ticket);
    });
    release();
    const names = await Promise.all(both);
    assert.equal(chosen.size, 2);
    assert.deepEqual(names.map(name => store.get(name).entries[0].content), ['different-0','different-1']);
});

test('a lost acknowledgement and a failed read-back can retry one book, but a replacement is never bound', async t => {
    const { state, events } = setup(t);
    const book = normalizeBook(lore, 'Fallback'), ticket = bookTicket(book.name);
    let stored, fault = true, writes = 0;
    state.request = (url, options) => {
        if (url === '/api/settings/get') return Response.json({ world_names: state.books });
        if (url === '/api/worldinfo/get') {
            if (fault) throw new Error('temporarily unavailable');
            return Response.json(stored);
        }
        const { name, data } = JSON.parse(options.body);
        writes++;
        state.books.push(name);
        stored = data;
        throw new Error('lost response');
    };
    await assert.rejects(bindNewBook(book, undefined, ticket), /bookUnconfirmed/);
    fault = false;
    assert.equal(await bindNewBook(book, undefined, ticket), ticket.name);
    assert.equal(writes, 1);
    assert.equal(events.length, 1);
    stored.entries[0].content = 'another device';
    await assert.rejects(confirmBook(ticket), /bookConflict/);
    await assert.rejects(bindNewBook(book, undefined, ticket), /bookConflict/);
    assert.equal(events.length, 1);
    assert.equal(writes, 1);
});

test('a conflicting create keeps the input and its single new ID without switching or overwriting on retry', async t => {
    const { host, calls, on, info } = setupInfo(t);
    const { Library, draft, draftChanged } = await import('../dist/library.js');
    const db = host.powerUserSettings, listeners = new Set();
    host.eventTypes.PERSONA_CREATED = 'created';
    host.eventSource.on = (_, cb) => listeners.add(cb);
    host.eventSource.removeListener = (_, cb) => listeners.delete(cb);
    for (const timing of ['before', 'after', 'extras', 'replacement', 'lost reply', 'lost after event', 'before switch']) {
        const id = timing + '.png', f = draft();
        Object.assign(f.user, { name: 'Test', title: 'Title', body: 'Original', notes: 'Private', tags: ['tag'] });
        const desired = structuredClone(f.user);
        const app = { form: f, items: list(), dirty: true, task(fn) { this.run = fn(); }, draw() {} };
        const start = calls.length;
        on('get', args => {
            assert.equal(timing, 'before switch');
            db.persona_descriptions[id].description = 'External';
            return args.persona;
        });
        on('create', args => {
            db.personas[id] = args.name;
            const record = db.persona_descriptions[id] = { description: args.description, title: args.title };
            if (timing === 'before' || timing === 'lost after event') record.description = 'External';
            for (const callback of listeners) callback({ avatarId: id, name: args.name, description: args.description, title: args.title });
            if (timing === 'extras') info()[id].tags = ['External'];
            if (timing === 'replacement') db.persona_descriptions[id] = { ...record };
            if (timing === 'after' || timing === 'lost reply') record.title = 'External';
            if (timing.startsWith('lost')) throw new TypeError('list failed');
            return id;
        });
        for (let i = 0; i < 2; i++) {
            Library.prototype.save.call(app, true);
            await assert.rejects(app.run, /conflict/);
            assert.equal(listeners.size, 0);
            assert.equal(f.id, id);
            assert.deepEqual(f.user, desired);
            assert.equal(draftChanged(f), true);
            assert.equal(app.dirty, true);
            assert.deepEqual(calls.slice(start).map(c => c.name), timing === 'before switch' ? ['create', 'get'] : ['create']);
        }
        if (timing === 'extras') assert.deepEqual(info()[id].tags, ['External']);
        if (timing === 'before') assert.equal(db.persona_descriptions[id].description, 'External');
    }
});

test('same-value edits and independent extras on creation still succeed', async t => {
    const { host, on, info } = setupInfo(t);
    const db = host.powerUserSettings, id = 'safe.png', user = { ...list()[0].user, notes: 'Mine' };
    host.eventTypes.PERSONA_CREATED = 'created';
    on('create', args => {
        db.personas[id] = args.name;
        db.persona_descriptions[id] = { ...db.persona_descriptions[first], title: args.title };
        info()[id] = { tags: ['External'] };
        return id;
    });
    assert.equal(await storePerson(null, user, 'Library', null), id);
    assert.deepEqual(info()[id], { notes: 'Mine', tags: ['External'] });
});

test('a late native list failure keeps exactly one new persona, its notes and a retryable avatar ID', async t => {
    const { host, on, state, info, calls } = setupInfo(t);
    const { Library, draft } = await import('../dist/library.js');
    const x = 'pending.png', f = draft();
    f.user = { ...f.user, name: 'Keeper', body: 'body', notes: 'note', tags: ['tag'] };
    state.request = () => new Response(null, { status: 404 });
    on('create', args => {
        host.powerUserSettings.personas[x] = args.name;
        host.powerUserSettings.persona_descriptions[x] = { description: args.description, title: '', depth: 2, position: 0, role: 0 };
        throw new Error('late');
    });
    let run;
    const app = { form: f, items: list(), dirty: true, task(fn){ run = fn(); }, draw(){}, releasePhoto(){},
        tr:k=>k, note(){}, abort:new AbortController() };
    Library.prototype.save.call(app, false);
    await assert.rejects(run, /defaultPending/);
    assert.equal(f.id, x);
    assert.equal(f.retryDefault, true);
    assert.deepEqual(info()[x], { notes: 'note', tags: ['tag'] });
    state.request = () => new Response(null);
    Library.prototype.save.call(app, false);
    await run;
    assert.equal(app.dirty, false);
    assert.equal(calls.filter(c=>c.name === 'create').length,1);
});

test('the native updated event puts notes and body in the same save before avatar-list I/O', async t => {
    const { host, on, info } = setupInfo(t, { [first]: { notes: 'previous' } });
    const initial = list()[0], receipt = {};
    const listeners = new Set();
    host.eventTypes.PERSONA_UPDATED = 'updated';
    host.eventSource.on = (key, cb) => { assert.equal(key, 'updated'); listeners.add(cb); };
    host.eventSource.removeListener = (_, cb) => listeners.delete(cb);
    let seen;
    on('update', async args => {
        host.powerUserSettings.persona_descriptions[first].description = args.description;
        for (const cb of listeners) await cb(first);
        seen = structuredClone(info()[first]);
        throw Error('list refresh interrupted');
    });
    const saved = await storePerson(first, { ...initial.user, body: 'new body', notes: 'new notes' }, initial.world, null, initial, receipt);
    assert.equal(saved, first);
    assert.equal(seen.notes, 'new notes');
    assert.deepEqual(receipt, { id: first, lateFailure: true });
    assert.equal(listeners.size, 0);
});

test('group auto-lock recovers a reverted opening only on the same unchanged group and explicit lock', async t => {
    const { host, on, state } = setup(t);
    host.groupId = 'g2';
    host.powerUserSettings.persona_auto_lock = true;
    let flushed = 0, changedGroup = false;
    host.saveMetadata = async () => { flushed++; };
    host.chatMetadata.persona = first;
    on('set', (_, target) => {
        state.active = host.chatMetadata.persona = target;
        if (changedGroup) host.groupId = 'g1';
        host.chatMetadata = { persona: first };
    });
    on('lock', ({type}, value) => {
        assert.deepEqual([type,value], ['chat','on']);
        host.chatMetadata.persona = second;
    });
    await activate(second);
    assert.equal(host.chatMetadata.persona, second);
    assert.equal(flushed,1);
    changedGroup = true;
    state.active = host.chatMetadata.persona = first;
    await activate(second);
    assert.equal(host.chatMetadata.persona, first);
    assert.equal(flushed,1);
});

test('raw book reads skip native migration and stale cache, and distinguish empty from missing', async t => {
    const { host, state, requests } = setup(t);
    state.books = ['Library'];
    host.loadWorldInfo = () => assert.fail('read-only operations must not migrate a book');
    let data = native, names = ['Library'];
    state.request = (url, init) => {
        if (url === '/api/settings/get') return Response.json({ world_names: names });
        assert.equal(url, '/api/worldinfo/get');
        assert.equal(init.cache, 'no-store');
        assert.deepEqual(JSON.parse(init.body), { name: 'Library' });
        return Response.json(data);
    };
    const normal = await readBook('Library');
    assert.ok(normal.entries.length);
    assert.equal(requests.length, 1);
    data = { entries: { 0: { uid: 0, key: ['flower'], content: 'second device' } } };
    assert.equal((await readBook('Library')).entries[0].content, 'second device');
    data = { entries: {} };
    assert.equal((await readBook('Library')).entries.length, 0);
    names = [];
    await assert.rejects(readBook('Library'), { message: 'missingBook' });
    state.request = () => new Response(null, { status: 404 });
    await assert.rejects(readBook('Library'), { message: 'missingBook' });
    delete host.getRequestHeaders;
    await assert.rejects(readBook('Library'), { message: 'hostVersion' });
    assert.equal(requests.filter(r => r.url === '/api/settings/get').length, 2);
});

test('book reads distinguish transport errors, invalid books, timeouts and an unavailable directory', async t => {
    const { state } = setup(t);
    state.books = ['Library'];
    for (const [respond, message] of [
        [() => new Response(null, { status: 503 }), 'bookReadFailed'],
        [() => { throw new TypeError('offline'); }, 'bookReadFailed'],
        [() => { throw new DOMException('timeout', 'TimeoutError'); }, 'readTimeout'],
        [() => new Response('{'), 'badBook'],
        [() => Response.json({ entries: [{}] }), 'badBook'],
        [() => Response.json({ entries: Array(5001).fill({ content: '' }) }), 'tooMuchText'],
    ]) {
        state.request = respond;
        await assert.rejects(readBook('Library'), { message });
    }
    for (const response of [new Response(null, { status: 503 }), new Response('{'), Response.json({})]) {
        state.request = url => url === '/api/settings/get' ? response : Response.json({ entries: {} });
        await assert.rejects(readBook('Library'), { message: 'bookReadFailed' });
    }
});

test('the extra check for an empty book observes cancellation before returning the result', async t => {
    const { host, state, requests } = setup(t);
    state.books = ['Library'];
    host.loadWorldInfo = async () => ({ entries: {} });
    const control = new AbortController();
    state.request = url => {
        if (url === '/api/worldinfo/get') return Response.json({ entries: {} });
        control.abort();
        return Response.json({ world_names: ['Library'] });
    };
    await assert.rejects(readBook('Library', control.signal), { message: 'cancel' });
    assert.equal(requests[1].init.signal, control.signal);
});

test('cancelled book reads skip late normalization and withdrawn bindings stop export', async t => {
    const { host, state } = setup(t);
    state.books=['Library'];
    assert.equal(stillBound(first,'Library'),true);
    let touches=0, finish;
    state.request=()=>new Promise(resolve=>{finish=resolve});
    const control=new AbortController();
    const result=readBook('Library',control.signal);
    control.abort();
    finish({ok:true,json(){touches++;return {entries:[]}}});
    await assert.rejects(result,{message:'cancel'});
    assert.equal(touches,0);
    state.books=[];
    assert.equal(stillBound(first,'Library'),false);
    state.books=['Library'];
    host.powerUserSettings.persona_descriptions[first].lorebook='Other';
    assert.equal(stillBound(first,'Library'),false);
});

test('a confirmed deletion that returns false reports failure without misreading another dialog', async t => {
    const { state, on, host } = setup(t);
    const dialogs = [{ type: 2, result: 1 }];
    host.Popup = { util: { popups: dialogs } };
    host.POPUP_TYPE = { CONFIRM: 2 };
    host.POPUP_RESULT = { AFFIRMATIVE: 1 };
    state.request = () => new Response(null);
    for (const answer of [0, null, 1]) {
        on('delete', async args => {
            assert.equal(args.silent, 'false');
            const own = { type: 2 };
            dialogs.push(own);
            await Promise.resolve();
            own.result = answer;
            dialogs.pop();
            return 'false';
        });
        if (answer === 1) await assert.rejects(remove(first), /deleteFailed/);
        else assert.equal(await remove(first), false);
    }
    on('delete', () => 'false');
    assert.equal(await remove(first), false);
    assert.equal(host.powerUserSettings.personas[first], 'Alex');
});

async function nativeClient(t) {
    const { registerHooks } = await import('node:module');
    const url = 'data:text/javascript,' + encodeURIComponent(
        'export let user_avatar; let callbacks;' +
        'export function set(id,handlers){user_avatar=id;callbacks=handlers}' +
        'export function setUserName(value,opts){callbacks.rename(value,opts)}' +
        'export function setPersonaDescription(){callbacks.redraw()}');
    const hook = registerHooks({ resolve(path, context, next) {
        if (path === '/script.js' || path === '/scripts/personas.js') return { url, shortCircuit: true };
        return next(path, context);
    } });
    const live = await import(url);
    t.after(() => { live.set(undefined); hook.deregister(); });
    return live;
}

async function reuseAvatar(t) {
    const test = setupInfo(t);
    const { host, state, on } = test;
    const p = host.powerUserSettings;
    const live = await nativeClient(t);
    host.name1 = 'Alex';
    host.accountStorage = {};
    const actions = {
        rename: t.mock.fn(name => { host.name1 = name; }),
        redraw: t.mock.fn(() => {
            if (p.persona_description_position === 1) p.persona_description_position = 0;
        }),
    };
    live.set(first, actions);
    Object.assign(p, {
        persona_description: 'One', persona_description_position: 4, persona_description_depth: 5,
        persona_description_role: 1, persona_description_lorebook: 'Library',
    });
    on('get', args => args.persona ?? (p.personas[state.active] ? state.active : Object.keys(p.personas)[0] ?? ''));
    on('delete', () => {
        delete p.personas[first];
        delete p.persona_descriptions[first];
        return 'true';
    });
    on('set', (_, id) => { assert.equal(id, first); }); // Same ID. Native 1.20.2 returns without applying the row.
    on('update', assert.fail); // A reselect must not rewrite stored profiles or emit edit events.
    await remove(first);
    p.personas[first] = '秋';
    p.persona_descriptions[first] = {
        title:'原样保留', description:'{{user}} | 恢复\n正文', position:3, depth:0, role:2, lorebook:'丙书',
        connections:[{ type:'character', id:'map.png' }],
    };
    assert.equal(await current(), '');
    return { ...test, p, live, actions };
}

test('reusing the current avatar after deletion applies the restored persona without selecting a different card', async t => {
    const { host, p, actions, calls } = await reuseAvatar(t);
    const rows = structuredClone(p.persona_descriptions);
    await activate(first);
    assert.equal(await current(), first);
    assert.deepEqual([host.name1, p.persona_description, p.persona_description_position,
        p.persona_description_depth, p.persona_description_role, p.persona_description_lorebook],
    ['秋', rows[first].description, 3, 0, 2, '丙书']);
    assert.deepEqual(p.persona_descriptions, rows);
    assert.equal(actions.rename.mock.callCount(), 1);
    assert.equal(actions.redraw.mock.callCount(), 1);
    assert.deepEqual(calls.filter(x => x.name === 'set').map(x => x.value), [first]);
    const edits = calls.filter(x => x.name === 'update').length;
    host.name1 = '临时姓名';
    await activate(first);
    assert.equal(host.name1, '临时姓名');
    assert.equal(actions.rename.mock.callCount(), 1);
    assert.equal(actions.redraw.mock.callCount(), 1);
    assert.equal(calls.filter(x => x.name === 'update').length, edits);
});

test('restoring the same name with empty fields clears old injection settings and normalizes the legacy position', async t => {
    const { p, actions } = await reuseAvatar(t);
    p.personas[first] = 'Alex';
    p.persona_descriptions[first] = { description:'', position:1, depth:2, role:0, lorebook:'' };
    await activate(first);
    assert.equal(await current(), first);
    assert.deepEqual([p.persona_description,p.persona_description_position,p.persona_description_depth,
        p.persona_description_role,p.persona_description_lorebook], ['',0,2,0,'']);
    assert.equal(p.persona_descriptions[first].position,1);
    assert.equal(actions.rename.mock.callCount(),0);
});

test('an unconfirmed name blocks both current identity and message sync until a successful retry', async t => {
    const { actions, host, p } = await reuseAvatar(t);
    const { matchesSelection } = await import('../dist/connections.js');
    const rename = actions.rename;
    actions.rename = () => {};
    await assert.rejects(activate(first), /switchFail/);
    assert.equal(await current(),'');
    assert.equal(matchesSelection(first,p),false);
    assert.equal(host.name1,'Alex');
    actions.rename = rename;
    await activate(first);
    assert.equal(await current(),first);
    assert.equal(host.name1,'秋');
});

test('confirming an already aligned replacement never asks the host to resave unchanged settings', async t => {
    const { p, saves, actions } = await reuseAvatar(t);
    p.personas[first] = 'Alex';
    p.persona_descriptions[first] = { description:'One', position:4, depth:5, role:1, lorebook:'Library' };
    const before = saves();
    await activate(first);
    assert.equal(await current(), first);
    assert.equal(actions.rename.mock.callCount(), 0);
    assert.equal(saves(), before);
});

test('an interrupted redraw is retried before the reused owner can be confirmed', async t => {
    const { actions, p } = await reuseAvatar(t);
    const redraw = actions.redraw;
    actions.redraw = () => { throw Error('redraw interrupted'); };
    await assert.rejects(activate(first), /redraw interrupted/);
    assert.equal(await current(), '');
    actions.redraw = redraw;
    await activate(first);
    assert.equal(redraw.mock.callCount(), 1);
    assert.equal(p.persona_description, p.persona_descriptions[first].description);
    assert.equal(await current(), first);
});

test('reused avatars cannot be confirmed if their descriptor or the chat changes during lookup', async t => {
    const { p, host, on, actions } = await reuseAvatar(t);
    const chat = host.chatMetadata;
    on('set', () => { host.chatMetadata = {}; });
    await assert.rejects(activate(first, () => host.chatMetadata === chat), /staleAction/);
    assert.equal(await current(),'');
    on('set', () => { p.persona_descriptions[first] = {...p.persona_descriptions[first],description:'覆盖'}; });
    await assert.rejects(activate(first), /staleAction|switchFail/);
    assert.equal(await current(),'');
    assert.equal(actions.rename.mock.callCount(),0);
    assert.equal(p.persona_description,'One');
});

test('conversion of a renamed active persona applies the native name only to the converted owner', async t => {
    const { host } = setupInfo(t);
    const live = await nativeClient(t);
    const rename = t.mock.fn(name => { host.name1 = name; });
    host.name1 = '改名';
    host.accountStorage = {};
    const p = host.powerUserSettings;
    p.persona_descriptions[first] = {description:'新正文',position:0,depth:2,role:0,lorebook:''};
    p.persona_description = '新正文';
    live.set(second,{rename});
    await refreshConverted(first);
    assert.equal(host.name1,'改名');
    live.set(first,{rename});
    await refreshConverted(first);
    assert.equal(host.name1,'Alex');
    assert.equal(rename.mock.callCount(),1);
    await refreshConverted(first);
    assert.equal(rename.mock.callCount(),1);
});

test('native user_avatar beats the previous selection while the host redraws a greeting', async t => {
    const live = await nativeClient(t);
    const { host, calls, on } = setup(t);
    host.accountStorage = {};
    host.name1 = 'Alex';
    host.powerUserSettings.personas[second] = 'ÁLPHA.PNG';
    const target = list()[0];
    on('get', a => {
        if (a.persona) queueMicrotask(() => live.set(second));
        return a.persona ?? second;
    });
    for (const op of ['set', 'delete', 'duplicate', 'update']) on(op, assert.fail);
    for (const action of [() => activate(first), () => remove(first), () => duplicate(first),
        () => storePerson(first, { ...target.user, body:'new' }, target.world, null, target)]) {
        live.set(first);
        await assert.rejects(action(), /avatarCollision/);
    }
    assert.ok(calls.every(x => x.name === 'get'));
    assert.equal(host.powerUserSettings.persona_descriptions[second].description, 'Two');
});

test('a slow native avatar refresh does not split the rename and the remaining edits across saves', async t => {
    const { EventEmitter } = await import('node:events');
    const { host, on } = setup(t);
    host.eventSource = new EventEmitter();
    Object.assign(host.eventTypes, {PERSONA_RENAMED:'renamed', PERSONA_UPDATED:'updated'});
    const listRefresh = Promise.withResolvers();
    const item = list()[0], detail = host.powerUserSettings.persona_descriptions[first];
    on('update', async args => {
        if (args.name) host.powerUserSettings.personas[first] = args.name;
        if (args.description) detail.description = args.description;
        host.eventSource.emit('updated', first);
        if (args.name) await listRefresh.promise;
        return first;
    });
    const saving = storePerson(first, { ...item.user, name:'Cloud', body:'same batch' }, item.world, null, item);
    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(host.powerUserSettings.personas[first], 'Cloud');
        assert.equal(detail.description, 'same batch');
    } finally {
        listRefresh.resolve();
        await saving;
    }
    assert.equal(host.eventSource.listenerCount('updated'), 0);
});

test('both committed edits and the requested identity precede the second slow list refresh', async t => {
    const { EventEmitter } = await import('node:events');
    const { Library, draft } = await import('../dist/library.js');
    const { host, state, on } = setup(t);
    host.eventSource = new EventEmitter();
    Object.assign(host.eventTypes, { PERSONA_RENAMED:'renamed', PERSONA_UPDATED:'updated' });
    const listRefresh = Promise.withResolvers();
    const item = list()[1], detail = host.powerUserSettings.persona_descriptions[second];
    const form = draft(item);
    Object.assign(form.user, { name:'Cloud', body:'fresh' });
    const ui = { form, dirty:true, abort:new AbortController(), modal:{close(){}},
        task(fn) { this.run = fn(); }, releasePhoto() {} };
    on('set', (_, id) => { state.active = id; });
    on('update', async args => {
        if (args.name) host.powerUserSettings.personas[second] = args.name;
        if (args.description) detail.description = args.description;
        host.eventSource.emit('updated', second);
        if (args.description) await listRefresh.promise;
        return second;
    });
    Library.prototype.save.call(ui, true);
    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(detail.description, 'fresh');
        assert.equal(state.active, second);
        assert.equal(host.eventSource.listenerCount('updated'), 0);
    } finally {
        listRefresh.resolve();
        await ui.run;
    }
});

test('a stale split-edit avatar list cannot recreate a deleted persona after an early save', async t => {
    const { EventEmitter } = await import('node:events');
    const { host, on, calls } = setup(t);
    host.eventSource = new EventEmitter();
    Object.assign(host.eventTypes, { PERSONA_RENAMED:'renamed', PERSONA_UPDATED:'updated' });
    const settings = host.powerUserSettings, item = list()[1];
    const refresh = Promise.withResolvers();
    on('update', async args => {
        if (args.name) settings.personas[second] = args.name;
        if (args.description) settings.persona_descriptions[second].description = args.description;
        host.eventSource.emit('updated', second);
        if (args.name) {
            const avatars = Object.keys(settings.personas);
            await refresh.promise;
            // SillyTavern 1.20.2 getUserAvatars(true) calls addMissingPersonas with the old response.
            for (const id of avatars) if (!settings.personas[id]) settings.personas[id] = '[Unnamed Persona]';
        }
        return second;
    });
    on('delete', ({ persona }) => {
        delete settings.personas[persona];
        delete settings.persona_descriptions[persona];
        return 'true';
    });
    assert.equal(await storePerson(second, { ...item.user, name:'Cloud', body:'fresh' }, '', null, item), second);
    const outcome = await remove(second).catch(e => e.message);
    refresh.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settings.personas[second], 'Cloud');
    assert.equal(settings.persona_descriptions[second].description, 'fresh');
    assert.equal(outcome, 'avatarListPending');
    assert.equal(calls.filter(c => c.name === 'delete').length, 0);
    assert.equal(await remove(second), true);
    assert.equal(Object.hasOwn(settings.personas, second), false);
});

test('split-edit avatar lists protect other cards until both settle, even after a failed refresh', async t => {
    const { EventEmitter } = await import('node:events');
    const { host, on, state } = setup(t);
    state.request = () => new Response(null);
    host.eventSource = new EventEmitter();
    Object.assign(host.eventTypes, { PERSONA_RENAMED:'renamed', PERSONA_UPDATED:'updated' });
    const settings = host.powerUserSettings, item = list()[1], receipt = {};
    const rename = Promise.withResolvers(), body = Promise.withResolvers();
    on('update', async args => {
        if (args.name) settings.personas[second] = args.name;
        if (args.description) settings.persona_descriptions[second].description = args.description;
        host.eventSource.emit('updated', second);
        await (args.name ? rename : body).promise;
        return second;
    });
    const prompts = t.mock.fn(() => 'false');
    on('delete', prompts);
    assert.equal(await storePerson(second, { ...item.user, name:'Lake', body:'new' }, '', null, item, receipt), second);
    await assert.rejects(remove(first), /avatarListPending/);
    assert.equal(await current(), first);
    rename.resolve();
    await new Promise(resolve => setImmediate(resolve));
    // A new, fast edit in the same account must neither wait for nor release the older request.
    on('update', args => {
        if (args.name) settings.personas[second] = args.name;
        if (args.description) settings.persona_descriptions[second].description = args.description;
        host.eventSource.emit('updated', second);
        return second;
    });
    const latest = list()[1];
    await storePerson(second, { ...latest.user, name:'Wave', body:'latest' }, '', null, latest);
    await assert.rejects(remove(first), /avatarListPending/);
    assert.equal(prompts.mock.callCount(), 0);
    host.powerUserSettings = structuredClone(settings);
    assert.equal(await remove(first), false);
    host.powerUserSettings = settings;
    body.reject(new Error('list offline'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(receipt.lateFailure, true);
    assert.equal(await remove(first), false);
    assert.equal(prompts.mock.callCount(), 2);
});

test('a split edit stopped by a field conflict still has an outstanding rename refresh', async t => {
    const { EventEmitter } = await import('node:events');
    const { host, state, on } = setup(t);
    host.eventSource = new EventEmitter();
    Object.assign(host.eventTypes, { PERSONA_RENAMED:'renamed', PERSONA_UPDATED:'updated' });
    const settings = host.powerUserSettings, item = list()[1], refresh = Promise.withResolvers();
    on('update', async args => {
        settings.personas[second] = args.name;
        settings.persona_descriptions[second].description = 'other editor';
        host.eventSource.emit('updated', second);
        await refresh.promise;
        return second;
    });
    state.request = () => new Response(null);
    on('delete', () => 'false');
    await assert.rejects(storePerson(second, { ...item.user, name:'Cloud', body:'draft' }, '', null, item), /conflict/);
    await assert.rejects(remove(second), /avatarListPending/);
    refresh.resolve();
    assert.equal(await remove(second), false);
    assert.equal(settings.persona_descriptions[second].description, 'other editor');
});

test('a host without update events still waits for both split commands and allows cancellation', async t => {
    const { host, state, on } = setup(t);
    host.eventTypes.PERSONA_RENAMED = 'renamed';
    const item = list()[1], settings = host.powerUserSettings;
    const rename = Promise.withResolvers(), body = Promise.withResolvers();
    on('update', async args => {
        if (args.name) settings.personas[second] = args.name;
        if (args.description) settings.persona_descriptions[second].description = args.description;
        await (args.name ? rename : body).promise;
        return second;
    });
    let complete = false;
    const edit = storePerson(second, { ...item.user, name:'Cloud', body:'fresh' }, '', null, item)
        .then(id => { complete = true; return id; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settings.persona_descriptions[second].description, 'Two');
    rename.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settings.persona_descriptions[second].description, 'fresh');
    assert.equal(complete, false);
    body.resolve();
    assert.equal(await edit, second);
    state.request = () => new Response(null);
    on('delete', () => 'false');
    assert.equal(await remove(second), false);
});

test('a failed list refresh after a confirmed split edit is still reported', async t => {
    const { EventEmitter } = await import('node:events');
    const { host, on } = setup(t);
    host.eventSource = new EventEmitter();
    Object.assign(host.eventTypes, { PERSONA_RENAMED:'renamed', PERSONA_UPDATED:'updated' });
    const failed = Promise.withResolvers();
    const item = list()[0], detail = host.powerUserSettings.persona_descriptions[first];
    on('update', async args => {
        if (args.name) host.powerUserSettings.personas[first] = args.name;
        if (args.description) detail.description = args.description;
        host.eventSource.emit('updated', first);
        if (args.description) await failed.promise;
        return first;
    });
    const receipt = {};
    const saving = storePerson(first, { ...item.user, name:'Rain', body:'kept' }, item.world, null, item, receipt);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(receipt.id, first);
    failed.reject(new Error('list offline'));
    assert.equal(await saving, first);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(receipt.lateFailure, true);
    assert.equal(detail.description, 'kept');
    assert.equal(host.eventSource.listenerCount('updated'), 0);
});

function copyReader(t, onEncode = () => {}) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
    Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: class {
        async readAsDataURL(file) {
            this.result = 'data:' + file.type + ';base64,' + Buffer.from(await file.arrayBuffer()).toString('base64');
            onEncode();
            this.onload();
        }
    } });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'FileReader', previous);
        else delete globalThis.FileReader;
    });
}

for (const id of ['Plain.PNG', '天 蓝#?%20.PNG']) {
    test('copy takes the original no-store pixels and keeps the complete native profile for ' + id, async t => {
        const { host, on, state, requests, info } = setupInfo(t, { [id]: { notes: text, tags: ['Blue', '海'] } });
        copyReader(t);
        const settings = host.powerUserSettings, other = id.toLowerCase(), target = 'result.png';
        settings.personas[other] = 'Other';
        settings.personas[id] = 'Alex';
        settings.persona_descriptions[id] = structuredClone(settings.persona_descriptions[first]);
        state.request = (path, init) => new Response(init.cache === 'no-store' ? 'current' : 'stale',
            { headers: { 'Content-Type': 'image/png' } });
        on('duplicate', assert.fail);
        on('create', args => {
            assert.deepEqual(args, {
                name: 'Alex', title: 'First', description: 'One', descriptionPosition: '4', descriptionDepth: '5',
                descriptionRole: '1', lorebook: 'Library', select: 'false', avatarPromptResize: 'false',
                avatar: 'data:image/png;base64,' + Buffer.from('current').toString('base64'),
            });
            settings.personas[target] = args.name;
            settings.persona_descriptions[target] = { description: args.description, title: args.title, position: 4,
                depth: 5, role: 1, lorebook: args.lorebook };
            return target;
        });
        const receipt = {};
        assert.equal(await duplicate(id, receipt), target);
        assert.equal(await receipt.photo.text(), 'current');
        assert.equal(receipt.created.id, target);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].url, portrait(id));
        assert.deepEqual([requests[0].init.cache, requests[0].init.mode, requests[0].init.redirect],
            ['no-store', 'same-origin', 'error']);
        assert.deepEqual(info()[target], info()[id]);
        assert.equal(settings.persona_descriptions[target].connections, undefined);
        assert.equal(state.active, first);
    });
}

for (const when of ['read', 'encoding', 'missing image', 'empty image']) {
    test('binary copy cannot create a stale or empty replacement during ' + when, async t => {
        const { host, state, calls, on } = setupInfo(t);
        const rows = host.powerUserSettings.persona_descriptions;
        copyReader(t, () => { if (when === 'encoding') rows[first].description = 'edited'; });
        state.request = () => {
            if (when === 'read') rows[first] = structuredClone(rows[first]);
            if (when === 'missing image') return new Response(null, { status: 404 });
            return new Response(when === 'empty image' ? '' : 'pixels', { headers: { 'Content-Type': 'image/png' } });
        };
        on('duplicate', assert.fail);
        on('create', assert.fail);
        await assert.rejects(duplicate(first), { message: when.includes('image') ? 'photoFail' : 'conflict' });
        assert.deepEqual(calls.map(c => c.name), ['get']);
    });
}

test('a lost binary copy response adopts its one new ID and retains the original for verification', async t => {
    const { host, on, state, info } = setupInfo(t, { [first]: { notes: 'memo' } });
    copyReader(t);
    state.request = () => new Response('pixels', { headers: { 'Content-Type': 'application/octet-stream' } });
    const target = 'offline.png', settings = host.powerUserSettings;
    on('create', args => {
        assert.ok(args.avatar.startsWith('data:image/png;base64,'));
        settings.personas[target] = args.name;
        settings.persona_descriptions[target] = structuredClone(settings.persona_descriptions[first]);
        throw new Error('late error');
    });
    const receipt = {};
    assert.equal(await duplicate(first, receipt), target);
    assert.equal(receipt.created.id, target);
    assert.equal(receipt.lateFailure, true);
    assert.equal(await receipt.photo.text(), 'pixels');
    assert.deepEqual(info()[target], { notes: 'memo' });
});

test('thumbnail fallback follows a specific native overwrite, stays bounded and detaches on shutdown', async t => {
    const { EventEmitter, getEventListeners } = await import('node:events');
    const { watchArtwork } = await import('../dist/main.js');
    const { noteAvatarOverwrite } = await import('../dist/host.js');
    const { host, requests } = setupInfo(t);
    host.eventTypes.PERSONA_CREATED = 'create';
    host.eventSource = new EventEmitter();
    const id = 'native-overwrite.png', other = 'another.png';
    host.powerUserSettings.personas[id] = 'One';
    host.powerUserSettings.personas[other] = 'Two';
    const form = new EventTarget(), file = new EventTarget(), target = { value: id };
    form.querySelector = key => ({ '#avatar_upload_file': file, '#avatar_upload_overwrite': target })[key];
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { configurable: true,
        value: { querySelector: key => key === '#form_upload_avatar' ? form : null } });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'document', previous);
        else delete globalThis.document;
    });
    const stop = watchArtwork();
    const reset = async () => {
        form.dispatchEvent(new Event('reset'));
        await new Promise(resolve => setImmediate(resolve));
    };
    const select = () => file.dispatchEvent(new Event('change'));
    select();
    await reset();
    file.files = [{}];
    await reset();
    select();
    target.value = other;
    await reset();
    assert.match(portrait(id, true), /^\/thumbnail\?/);
    assert.match(portrait(other, true), /^\/thumbnail\?/);
    target.value = id;
    select();
    await reset();
    assert.equal(portrait(id, true), portrait(id));
    const owner = host.powerUserSettings;
    host.powerUserSettings = structuredClone(owner);
    assert.match(portrait(id, true), /^\/thumbnail\?/);
    host.powerUserSettings = owner;
    assert.equal(portrait(id, true, host), portrait(id));
    assert.match(portrait(other, true), /^\/thumbnail\?/);
    for (let i = 0; i < 8; ++i) {
        const next = 'replacement-' + i + '.png';
        host.powerUserSettings.personas[next] = 'Test';
        noteAvatarOverwrite(next);
        assert.equal(portrait(next, true), portrait(next));
    }
    assert.match(portrait(id, true), /^\/thumbnail\?/);
    stop();
    assert.equal(getEventListeners(form, 'reset').length, 0);
    assert.equal(getEventListeners(file, 'change').length, 0);
    assert.equal(requests.length, 0);
});
