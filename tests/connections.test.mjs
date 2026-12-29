import test from 'node:test';
import assert from 'node:assert/strict';
import { chatLoading, checkRestore, connectedIds, connectionConflicts, pendingExtras, reconcileOwners, recoverExtras, stillSameChat, unconfirmedSelection, watchConnections } from '../dist/connections.js';
import { activate, current, favoriteIds, forgetFavorite, getItem, remember, syncCardInfo, toggleLock } from '../dist/host.js';
import { artwork, linkArtwork } from '../dist/art.js';
import { setImmediate as tick } from 'node:timers/promises';
import { actions, editorTools } from '../dist/management.js';
import { Library } from '../dist/library.js';

const reusable = 'Traveler (Persona).png';
test('owner cleanup publishes one ordered favorite list, leaving unrelated links intact', () => {
    const ids = Array.from({ length: 120 }, (_, i) => i + ' (Persona).png');
    let favorites = [ids[7], 'photo.png', ...ids], writes = 0;
    const prefs = {
        owners: Object.fromEntries(ids.map(id => [id, 'first'])),
        get favorites() { return favorites; },
        set favorites(next) { favorites = next; writes++; },
    };
    const ctx = { extensionSettings: { personaManager: prefs }, powerUserSettings: {
        personas: { 'photo.png': 'Other', ...Object.fromEntries(ids.map(id => [id, 'Profile'])) },
        persona_descriptions: { 'photo.png': {}, ...Object.fromEntries(ids.map((id, i) => [id, { pmxIdentity: i % 3 === 1 ? 'first' : 'second' }])) },
    } };
    reconcileOwners(ctx);
    assert.deepEqual(favorites, [...new Set([ids[7], 'photo.png', ...ids.filter((_, i) => i % 3 === 1)])]);
    assert.equal(writes, 1);
    assert.equal(pendingExtras(ctx).length, 80);
    reconcileOwners(ctx);
    assert.equal(writes, 1);
    reconcileOwners(ctx, [ids[7]]);
    assert.equal(writes, 1);
});

test('matching active links keeps description order and ignores inherited, missing and malformed records', () => {
    const link = { type: 'group', id: 'team' };
    const details = Object.assign(Object.create({ inherited: { connections: [link] } }), {
        third: { connections: [null, { ...link, type: 'character' }, link, link] },
        orphan: { connections: [link] }, invalid: { connections: link }, empty: null,
        first: { connections: [link] }, second: { connections: [{ ...link, id: 'elsewhere' }] },
    });
    const personas = Object.assign(Object.create({ orphan: 'orphan' }), {
        first: 'F', second: 'S', third: 'T', inherited: 'I', invalid: 'M', empty: 'E',
    });
    assert.deepEqual(connectedIds({ groupId: 'team', powerUserSettings: { personas, persona_descriptions: details } }),
        ['third', 'first']);
});

test('converted and ordinary filenames preserve legacy data and detach it intact after an identity change', () => {
    const id = reusable, plain = '123-Traveler.png';
    const prefs = { favorites: [id, plain], cardInfo: { [id]: { notes: 'old' } }, illustrations: { [id]: { key: 'old' } } };
    const host = { personas: { [id]: 'N', [plain]: 'N' }, persona_descriptions: { [id]: {}, [plain]: {} } };
    const ctx = { extensionSettings: { personaManager: prefs }, powerUserSettings: host, saveSettingsDebounced: assert.fail };
    reconcileOwners(ctx);
    const token = prefs.owners[id];
    assert.match(token, /^[0-9a-f]{24}$/);
    assert.equal(host.persona_descriptions[id].pmxIdentity, token);
    const other = prefs.owners[plain];
    assert.match(other, /^[0-9a-f]{24}$/);
    assert.equal(host.persona_descriptions[plain].pmxIdentity, other);
    assert.notEqual(token, other);
    host.persona_descriptions[id] = { ...host.persona_descriptions[id], description: 'ordinary change' };
    reconcileOwners(ctx);
    assert.equal(prefs.cardInfo[id].notes, 'old');
    assert.equal(prefs.owners[id], token);
    host.persona_descriptions[id] = { description: 'new persona' };
    reconcileOwners(ctx);
    assert.deepEqual(prefs, { favorites: [plain], owners: { [plain]: other }, cardInfo: {}, illustrations: {},
        unlinked: { [id]: [{ token, favorite: true, cardInfo: { notes: 'old' }, illustration: { key: 'old' } }] } });
});

const stock = 'user-default.png';
const picture = { key: 'ab'.repeat(16), format: 'png', scaled: false, width: 8, height: 8, crop: { x: 2, y: 1, size: 5 } };
const privateInfo = { notes: 'private', tags: ['one'] };
test('legacy stock data and missing ordinary personas wait for confirmation without losing a byte or starting any save', t => {
    const { host, state } = setup(t);
    const settings = host.powerUserSettings;
    settings.personas[stock] = 'New';
    settings.persona_descriptions[stock] = {};
    const prefs = { favorites: [stock, 'gone.png'], cardInfo: { [stock]: privateInfo }, illustrations: { [stock]: picture } };
    host.extensionSettings = { personaManager: prefs };
    reconcileOwners(host);
    reconcileOwners(host);
    assert.equal(state.saves, 0);
    assert.deepEqual(settings.persona_descriptions[stock], {});
    assert.deepEqual(settings.persona_descriptions[B], {});
    assert.deepEqual(favoriteIds(), []);
    assert.equal(artwork(stock), undefined);
    assert.equal(getItem(stock).user.notes, undefined);
    assert.equal(getItem(stock).user.tags, undefined);
    syncCardInfo(B, stock);
    assert.equal(getItem(B).user.notes, undefined);
    assert.deepEqual(pendingExtras(host), [
        { id: stock, entry: { favorite: true, cardInfo: privateInfo, illustration: picture } },
        { id: 'gone.png', entry: { favorite: true } },
    ]);
    const original = pendingExtras(host)[0].entry;
    assert.equal(original.cardInfo, privateInfo);
    assert.equal(original.illustration, picture);
    host.extensionSettings.personaManager = structuredClone(prefs);
    assert.throws(() => recoverExtras(host, stock, original, B), { message: 'staleAction' });
    const saved = pendingExtras(host)[0].entry;
    linkArtwork(stock, { ...picture, key: 'cd'.repeat(16) });
    assert.throws(() => recoverExtras(host, stock, saved, stock), { message: 'extrasOccupied' });
    assert.equal(artwork(stock).key, 'cd'.repeat(16));
    recoverExtras(host, stock, saved, B);
    assert.equal(state.saves, 2);
    assert.throws(() => recoverExtras(host, stock, saved, B), { message: 'staleAction' });
    reconcileOwners(host);
    assert.deepEqual(artwork(B), picture);
    assert.deepEqual(favoriteIds(), [B]);
    assert.equal(getItem(B).user.notes, privateInfo.notes);
    assert.deepEqual(getItem(B).user.tags, privateInfo.tags);
    assert.equal(getItem(stock).user.notes, undefined);
    assert.equal(pendingExtras(host).length, 1);
});

for (const id of [stock, reusable, '1700000000000-Travel.png', '__proto__']) {
    test('silent replacement, repeated native restore, same-name backups and late reattachment for ' + id, t => {
        const { host, state } = setup(t);
        const settings = host.powerUserSettings;
        settings.personas = { ...settings.personas, [id]: 'Original' };
        settings.persona_descriptions = { ...settings.persona_descriptions, [id]: { description: 'First' } };
        host.extensionSettings = { personaManager: {} };
        remember({ cardInfo: { [id]: privateInfo } }, id);
        linkArtwork(id, picture);
        remember({ favorites: [id] }, id);
        const original = structuredClone(settings.persona_descriptions[id]);
        assert.match(original.pmxIdentity, /^[0-9a-f]{24}$/);
        settings.personas[id] = 'Renamed';
        settings.persona_descriptions[id].description = 'Edited';
        reconcileOwners(host);
        assert.equal(getItem(id).user.notes, privateInfo.notes);
        delete settings.personas[id];
        delete settings.persona_descriptions[id];
        reconcileOwners(host);
        assert.deepEqual(favoriteIds(), []);
        assert.equal(pendingExtras(host).length, 1);
        settings.personas = { ...settings.personas, [id]: 'Original' };
        settings.persona_descriptions = { ...settings.persona_descriptions, [id]: structuredClone(original) };
        // No created event, no second mount. Reading the favorite list must see the restored owner.
        assert.deepEqual(favoriteIds(), [id]);
        assert.deepEqual(artwork(id), picture);
        assert.equal(getItem(id).user.notes, privateInfo.notes);
        assert.equal(pendingExtras(host).length, 0);
        assert.equal(state.saves, 3);
        settings.persona_descriptions[id] = { description: 'First', pmxIdentity: 'cc'.repeat(12) };
        syncCardInfo(C, id);
        assert.equal(getItem(C).user.notes, undefined);
        assert.deepEqual(favoriteIds(), []);
        assert.equal(artwork(id), undefined);
        assert.equal(getItem(id).user.notes, undefined);
        linkArtwork(id, { ...picture, key: '22'.repeat(16) });
        settings.persona_descriptions[id] = {};
        assert.equal(artwork(id), undefined);
        assert.equal(pendingExtras(host).length, 2);
        settings.persona_descriptions[id] = structuredClone(original);
        assert.equal(getItem(id).user.notes, privateInfo.notes);
        assert.deepEqual(artwork(id), picture);
        assert.equal(pendingExtras(host).length, 1);
        assert.equal(Object.getPrototypeOf(host.extensionSettings.personaManager.owners), Object.prototype);
        assert.equal(Object.prototype.pmxIdentity, undefined);
    });
}

test('a last favorite removed and added after recreation belongs to the new persona', t => {
    const { host } = setup(t);
    const id = reusable;
    const prefs = { favorites: [id], owners: false };
    host.extensionSettings = { personaManager: prefs };
    host.powerUserSettings.personas[id] = 'Traveler';
    host.powerUserSettings.persona_descriptions[id] = {};
    reconcileOwners(host);
    const token = prefs.owners[id];
    assert.ok(token);
    forgetFavorite(id);
    assert.equal(host.extensionSettings.personaManager.owners[id], undefined);
    host.powerUserSettings.persona_descriptions[id] = {};
    remember({ favorites: [id] }, id);
    reconcileOwners(host);
    assert.deepEqual(host.extensionSettings.personaManager.favorites, [id]);
    assert.notEqual(host.extensionSettings.personaManager.owners[id], token);
});

test('manual recovery leaves the native description slot free through a paused or retried restore', t => {
    const { host, state } = setup(t);
    const { personas, persona_descriptions: rows } = host.powerUserSettings;
    const id = reusable;
    const entry = { token: 'old', favorite: true, cardInfo: privateInfo, illustration: picture };
    host.extensionSettings = { personaManager: { unlinked: { [id]: [entry] } } };
    const saved = structuredClone(host.extensionSettings);
    personas[id] = 'Night';
    for (let attempt = 0; attempt < 2; attempt++) {
        const [pending] = pendingExtras(host);
        assert.throws(() => recoverExtras(host, pending.id, pending.entry, id), { message: 'extrasPending' });
        assert.equal(Object.hasOwn(rows, id), false);
        assert.deepEqual(host.extensionSettings, saved);
        assert.equal(state.saves, 0);
        host.extensionSettings = structuredClone(host.extensionSettings);
        reconcileOwners(host);
    }
    const full = { pmxIdentity: 'old', description: 'Night body', title: 'Night title', lorebook: 'Atlas',
        position: 2, depth: 6, role: 1, connections: [character('Sea.png')] };
    if (!(id in rows)) rows[id] = structuredClone(full);
    assert.equal(getItem(id).user.notes, privateInfo.notes);
    assert.deepEqual(getItem(id).user.tags, privateInfo.tags);
    assert.deepEqual(artwork(id), picture);
    assert.deepEqual(favoriteIds(), [id]);
    assert.deepEqual(rows[id], full);
    assert.deepEqual(pendingExtras(host), []);
    assert.equal(state.saves, 0);
});

test('partial native restores quarantine only the matching old marker with a contradictory name', async t => {
    const { host, state } = setup(t);
    const { personas, persona_descriptions: rows } = host.powerUserSettings;
    const conflict = { token: 'night', favorite: true, cardInfo: privateInfo, illustration: picture };
    const same = { token: 'ok', cardInfo: { notes: 'same' } };
    const unrelated = { token: 'unrelated', cardInfo: { notes: 'other' } };
    const prefs = { unlinked: { [stock]: [unrelated, conflict], [reusable]: [same] } };
    const unreadable = { text: assert.fail };
    host.extensionSettings = { personaManager: { unlinked: { [stock]: [{ cardInfo: privateInfo }] } } };
    await checkRestore(host, unreadable);
    host.extensionSettings = { personaManager: prefs };
    personas[stock] = 'Day';
    personas[reusable] = 'Matching';
    const incoming = {
        personas: { [stock]: 'Night', [reusable]: 'Matching' },
        persona_descriptions: {
            [stock]: { pmxIdentity: 'night', description: 'Night body' },
            [reusable]: { pmxIdentity: 'ok', description: 'Same owner' },
        },
    };
    let finish;
    const slow = checkRestore(host, { text: () => new Promise(resolve => { finish = resolve; }) });
    const quick = checkRestore(host, new Blob(['{}']));
    Object.assign(rows, structuredClone(incoming.persona_descriptions));
    await quick;
    assert.equal(getItem(stock).user.notes, undefined);
    assert.deepEqual(favoriteIds(), []);
    finish(JSON.stringify(incoming));
    await slow;
    assert.equal(getItem(reusable).user.notes, 'same');
    assert.equal(conflict.restoreConflict, true);
    assert.equal(unrelated.restoreConflict, undefined);
    assert.equal(state.saves, 0);
    assert.equal(artwork(stock), undefined);
    assert.equal(getItem(stock).user.notes, undefined);
    assert.deepEqual(rows[stock], incoming.persona_descriptions[stock]);
    assert.equal(personas[stock], 'Day');
    await checkRestore(host, unreadable);
    host.extensionSettings.personaManager = structuredClone(prefs);
    reconcileOwners(host);
    assert.equal(getItem(stock).user.notes, undefined);
    assert.equal(artwork(stock), undefined);
    const { entry } = pendingExtras(host).find(row => row.entry.token === 'night');
    recoverExtras(host, stock, entry, stock);
    assert.deepEqual(artwork(stock), picture);
    assert.equal(getItem(stock).user.notes, privateInfo.notes);
    assert.deepEqual(favoriteIds(), [stock]);
    assert.equal(state.saves, 1);
});

test('two restores selected before either name is registered verify the name actually used by the host', async t => {
    const { host, state } = setup(t);
    const { personas, persona_descriptions: rows } = host.powerUserSettings;
    const details = { pmxIdentity: 'old', description: 'Old text' };
    const file = (name, marked) => new Blob([JSON.stringify({
        personas: { [reusable]: name }, persona_descriptions: { [reusable]: marked ? details : {} },
    })]);
    const old = file('Old', true), other = file('Other', false);
    for (const [files, actual, conflict] of [
        [[old, other], 'Other', true], [[other, old], 'Other', true], [[other, old], 'Old', false],
        [[old, old], 'Renamed', false], [[old], 'Renamed', false],
    ]) {
        delete personas[reusable];
        delete rows[reusable];
        const entry = { token: 'old', favorite: true, cardInfo: privateInfo, illustration: picture };
        host.extensionSettings = { personaManager: { unlinked: { [reusable]: [entry] } } };
        await Promise.all(files.map(file => checkRestore(host, file)));
        personas[reusable] = actual;
        rows[reusable] = { ...details };
        host.extensionSettings = structuredClone(host.extensionSettings);
        reconcileOwners(host);
        assert.equal(getItem(reusable).user.notes, conflict ? undefined : privateInfo.notes);
        assert.deepEqual(artwork(reusable), conflict ? undefined : picture);
        assert.deepEqual(favoriteIds(), conflict ? [] : [reusable]);
        assert.equal(pendingExtras(host)[0]?.entry.restoreConflict, conflict || undefined);
        assert.equal(personas[reusable], actual);
        assert.deepEqual(rows[reusable], details);
        personas[reusable] = 'Later rename';
        assert.equal(getItem(reusable).user.notes, conflict ? undefined : privateInfo.notes);
    }
    assert.equal(state.saves, 0);
});

test('completed restores at the same ID do not turn a later ordinary rename into an overlap', async t => {
    const { host } = setup(t);
    const { personas, persona_descriptions: rows } = host.powerUserSettings;
    const entry = { token: 'old', cardInfo: privateInfo };
    host.extensionSettings = { personaManager: { unlinked: { [reusable]: [entry] } } };
    for (const token of ['other', 'old']) {
        delete personas[reusable];
        delete rows[reusable];
        const data = { personas: { [reusable]: token }, persona_descriptions: { [reusable]: { pmxIdentity: token } } };
        await checkRestore(host, new Blob([JSON.stringify(data)]));
        personas[reusable] = 'Renamed after restore';
        Object.assign(rows, data.persona_descriptions);
        assert.equal(getItem(reusable).user.notes, token === 'old' ? privateInfo.notes : undefined);
    }
    assert.deepEqual(pendingExtras(host), []);
});

test('a large native backup is not read twice and leaves unverified data available for manual recovery', async t => {
    const { host, state } = setup(t);
    const { personas, persona_descriptions: rows } = host.powerUserSettings;
    const entry = { token: 'old', cardInfo: privateInfo };
    host.extensionSettings = { personaManager: { unlinked: { [stock]: [entry] } } };
    await checkRestore(host, { size: 6 * 1024 * 1024 + 1, text: assert.fail });
    personas[stock] = 'Restored';
    rows[stock] = { pmxIdentity: 'old', description: 'Restored text' };
    host.extensionSettings = structuredClone(host.extensionSettings);
    reconcileOwners(host);
    assert.equal(getItem(stock).user.notes, undefined);
    assert.equal(state.saves, 0);
    const pending = pendingExtras(host)[0];
    assert.equal(pending.entry.restoreConflict, undefined);
    recoverExtras(host, stock, pending.entry, stock);
    assert.equal(getItem(stock).user.notes, privateInfo.notes);
    assert.equal(rows[stock].description, 'Restored text');
    assert.equal(state.saves, 1);
});

test('unmarked, invalid or ordinary restores do not keep a legitimate owner from reattaching', async t => {
    const { host } = setup(t);
    const { personas, persona_descriptions: rows } = host.powerUserSettings;
    const entry = { token: 'mine', cardInfo: privateInfo };
    const prefs = { unlinked: { [stock]: [entry] } };
    host.extensionSettings = { personaManager: prefs };
    personas[stock] = 'Name after rename';
    await assert.rejects(checkRestore(host, new Blob(['invalid JSON'])), SyntaxError);
    for (const details of [{}, { pmxIdentity: 'other' }]) {
        await checkRestore(host, new Blob([JSON.stringify({
            personas: { [stock]: 'Different' }, persona_descriptions: { [stock]: details },
        })]));
    }
    assert.equal(entry.restoreConflict, undefined);
    rows[stock] = { pmxIdentity: entry.token };
    assert.equal(getItem(stock).user.notes, privateInfo.notes);
    personas[stock] = 'Another name';
    reconcileOwners(host);
    assert.equal(getItem(stock).user.notes, privateInfo.notes);
});

const A = 'a.png', B = 'b.png', C = 'c.png';
const character = id => ({ type: 'character', id });
const group = id => ({ type: 'group', id });
const settings = () => ({
    personas: { [A]: '甲', [B]: '乙', [C]: '丙' },
    persona_descriptions: { [A]: { description: '甲', connections: [] }, [B]: {}, [C]: {} },
    persona_allow_multi_connections: false,
});

function setup(t, nativeLoader) {
    const listeners = new Map();
    const eventSource = {
        on(event, action) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event).add(action);
        },
        removeListener(event, action) { listeners.get(event)?.delete(action); },
        async emit(event, ...args) {
            for (const fn of [...(listeners.get(event) ?? [])]) await fn(...args);
        },
    };
    const state = {
        name: '第一章', active: A, selections: [], requests: [], saves: 0,
        response: () => Response.json([A, B, C]), get: id => id ?? state.active,
    };
    const host = {
        eventTypes: { CHARACTER_RENAMED: 'rename', CHAT_CHANGED: 'chat', PERSONA_CHANGED: 'persona', PERSONA_DELETED: 'delete',
            PERSONA_LOCK_CHANGED: 'lock', PERSONA_SELECTION_REQUESTED: 'choose' },
        eventSource, powerUserSettings: settings(),
        characters: [{ avatar: '塔.png' }, { avatar: '海.png' }],
        groups: [{ id: 'garden' }], characterId: 0, groupId: null, chatMetadata: { persona: A },
        getCurrentChatId: () => state.name, getRequestHeaders: () => ({}),
        saveSettingsDebounced: () => state.saves++,
        SlashCommandParser: { commands: {
            'persona-get': { callback: args => state.get(args.persona) },
            'persona-set': { callback: async (args, value) => {
                state.selections.push({ args, value });
                state.active = value;
                await eventSource.emit('persona', value);
                return '';
            } },
        } },
    };
    const previous = globalThis.window;
    globalThis.window = { SillyTavern: { getContext: () => ({ ...host }) } };
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        state.requests.push({ url, init });
        return state.response();
    });
    if (nativeLoader) {
        eventSource.on('chat', nativeLoader);
        eventSource.makeFirst = (event, action) => listeners.set(event, new Set([action, ...listeners.get(event)]));
    }
    const stop = watchConnections();
    t.after(() => {
        stop();
        if (previous === undefined) delete globalThis.window;
        else globalThis.window = previous;
    });
    const go = (target, lock, name = '第一章') => {
        host.characterId = typeof target === 'number' ? target : null;
        host.groupId = typeof target === 'string' ? target : null;
        host.chatMetadata = lock == null ? {} : { persona: lock };
        state.name = name;
        return eventSource.emit('chat', name);
    };
    return { host, state, go, stop, listeners, emit: eventSource.emit };
}

test('rename moves exact avatar connections once and keeps groups, foreign fields and other owners', async t => {
    const { host, state, emit, stop, listeners } = setup(t);
    const from = '塔.png', to = '塔新名.png';
    const records = host.powerUserSettings.persona_descriptions;
    const extra = { type: 'foreign', id: from, note: 'stay' };
    const existing = { ...character(to), note: 'keep' };
    records[A].connections = [character(from), group(from), character(from), existing, extra, null, character('塔')];
    records[B].connections = [{ ...character(from), custom: 8 }, group(to)];
    records[C].connections = [character(to), character('other.png'), character('other.png')];
    const other = records[C].connections;
    for (const args of [[from], [from, null], [from, from], [null, to], ['塔.PNG', to]]) await emit('rename', ...args);
    assert.equal(state.saves, 0);
    await emit('rename', from, to);
    await emit('rename', from, to);
    assert.equal(state.saves, 1);
    assert.deepEqual(records[A].connections, [existing, group(from), extra, null, character('塔')]);
    assert.deepEqual(records[B].connections, [{ ...character(to), custom: 8 }, group(to)]);
    assert.equal(records[A].description, '甲');
    assert.equal(records[C].connections, other);
    assert.deepEqual(connectionConflicts(A, host.powerUserSettings), [character(to)]);
    stop();
    stop();
    await emit('rename', to, 'other.png');
    assert.equal(state.saves, 1);
    assert.ok([...listeners.values()].every(set => !set.size));
});

test('restored exclusive conflicts are reported by type and ID without editing either record', () => {
    const data = settings(), records = data.persona_descriptions;
    records[A].connections = [character('one'), group('two'), group('one'), character('one'), null, group('stale')];
    records[B].connections = [group('two'), character('one'), group('two')];
    records[C].connections = { invalid: true };
    records['missing.png'] = { connections: [group('stale')] };
    const before = structuredClone(data);
    const conflicts = connectionConflicts(A, data);
    assert.deepEqual(conflicts, [character('one'), group('two')]);
    assert.deepEqual(connectionConflicts(B, data), [group('two'), character('one')]);
    assert.deepEqual(connectionConflicts('missing.png', data), []);
    conflicts[0].id = 'changed';
    assert.deepEqual(data, before);
    assert.deepEqual(connectionConflicts(A, { ...data, persona_allow_multi_connections: true }), []);
});

test('same-name chat switches use an existing explicit chat lock for characters and groups only once', async t => {
    const { go, state, emit, host } = setup(t);
    await go(1, B);
    assert.equal(state.active, B);
    await go('garden', A);
    assert.equal(state.active, A);
    state.active = C;
    await emit('persona', C);
    await emit('chat', state.name);
    assert.equal(state.active, C);
    assert.deepEqual(state.selections, [B, A].map(value => ({ args: { mode: 'lookup' }, value })));
    assert.equal(state.requests.length, 2);
    assert.ok(state.requests.every(({ url, init }) => url === '/api/avatars/get' && init.method === 'POST'));
    assert.equal(host.chatMetadata.persona, A);
    assert.equal(state.saves, 0);
});

test('different names, unlocked connections, active locks and stale event data are left to the host', async t => {
    const { host, state, go, emit } = setup(t);
    host.powerUserSettings.default_persona = B;
    host.powerUserSettings.persona_allow_multi_connections = true;
    host.powerUserSettings.persona_descriptions[A].connections = [character('海.png')];
    host.powerUserSettings.persona_descriptions[B].connections = [character('海.png')];
    await go(1, B, '第二章');
    await go(0, B);
    await go(1, null);
    const request = { personas: [A, B], selected: undefined };
    await emit('choose', request);
    assert.equal(request.selected, undefined);
    await go(0, A);
    await go('garden', 'missing.png');
    await go(1, ' b.png');
    await go(0, A);
    host.characterId = 1;
    host.chatMetadata.persona = B;
    await emit('chat', state.name); // 旧元数据仍挂在加载中的新对象上。
    await emit('chat', '迟到的事件');
    await go(0, B);
    await go(null, B);
    await go(1, B);
    assert.deepEqual(state.requests, []);
    assert.deepEqual(state.selections, []);
});

test('a rename reload or manual choice made during loading does not count as a missed chat lock', async t => {
    const { state, host, emit, go } = setup(t);
    await emit('rename', '塔.png', '新塔.png');
    host.characters[0].avatar = '新塔.png';
    await go(0, B);
    host.characterId = 1;
    state.active = C;
    await emit('persona', C);
    await go(1, B);
    assert.equal(state.active, C);
    assert.deepEqual(state.requests, []);
    assert.deepEqual(state.selections, []);
});

test('a missing avatar or failed verification never creates a persona, clears the lock or falls back by name', async t => {
    const { host, state, go } = setup(t);
    state.response = () => Response.json([A]);
    await go(1, B);
    state.response = () => new Response(null, { status: 503 });
    await go(0, B);
    state.response = () => { throw Error('offline'); };
    await go(1, B);
    state.response = () => Response.json([A, B]);
    state.get = () => A;
    await go(0, B);
    assert.equal(state.requests.length, 4);
    assert.deepEqual(state.selections, []);
    assert.equal(host.chatMetadata.persona, B);
    assert.equal(state.saves, 0);
});

for (const reason of ['persona', 'lock', 'choose', 'new chat', 'unmount', 'metadata', 'manual without event']) {
    test('pending avatar lookup yields to ' + reason, async t => {
        const { state, go, emit, host, stop } = setup(t);
        const started = Promise.withResolvers(), wait = Promise.withResolvers();
        state.response = () => { started.resolve(); return wait.promise; };
        const switching = go(1, B);
        await started.promise;
        if (reason === 'unmount') stop();
        else if (reason === 'new chat') await go(0, C, '第三章');
        else if (reason === 'metadata') host.chatMetadata = { persona: B };
        else if (reason === 'manual without event') state.active = C;
        else await emit(reason);
        wait.resolve(Response.json([A, B, C]));
        await switching;
        assert.deepEqual(state.selections, []);
        if (reason === 'unmount') assert.ok(state.requests[0].init.signal.aborted);
    });
}

test('a change during persona-get invalidates the final lookup command before it can switch', async t => {
    const { state, host, go } = setup(t);
    const started = Promise.withResolvers(), wait = Promise.withResolvers();
    state.get = id => {
        if (!id) return state.active;
        started.resolve();
        return wait.promise;
    };
    const switching = go(1, B);
    await started.promise;
    host.chatMetadata.persona = C;
    wait.resolve(B);
    await switching;
    assert.deepEqual(state.selections, []);
});

test('same chat name follows the explicit lock, only connection or default in that order', async t => {
    const { host, state, go } = setup(t);
    const settings = host.powerUserSettings;
    settings.default_persona = C;
    settings.persona_descriptions[B].connections = [character('海.png'), group('garden')];
    await go(1, null);
    assert.equal(state.active, B);
    assert.deepEqual(host.chatMetadata, {});
    await go(0, null);
    assert.equal(state.active, C);
    await go('garden', null);
    assert.equal(state.active, B);
    await go(1, A);
    assert.equal(state.active, A);
    settings.persona_descriptions[B].connections = [];
    await go('garden', null);
    assert.equal(state.active, C);
    assert.deepEqual(host.chatMetadata, {});
    assert.equal(state.saves, 0);
});

test('the active target respects descriptor order and keeps character and group IDs separate', t => {
    const { host } = setup(t);
    host.powerUserSettings.persona_descriptions = {
        [B]: { connections: [character('塔.png')] },
        [C]: { connections: [group('塔.png')] },
        [A]: { connections: [character('塔.png')] },
    };
    assert.deepEqual(connectedIds(host), [B, A]);
    const same = stillSameChat();
    assert.ok(same());
    host.characterId = null;
    assert.deepEqual(connectedIds(host), []);
    host.groupId = '塔.png';
    assert.deepEqual(connectedIds(host), [C]);
    assert.equal(same(), false);
});

test('a real selection clears an uncertain current persona, lock changes alone do not', async t => {
    const { host, emit } = setup(t);
    unconfirmedSelection.add(host.powerUserSettings);
    await emit('lock', { type: 'default' });
    await emit('lock', { type: 'chat' });
    assert.ok(unconfirmedSelection.has(host.powerUserSettings));
    await emit('persona', B);
    assert.equal(unconfirmedSelection.has(host.powerUserSettings), false);
});

test('native deletion blocks fallback before and after notification until a real selection', async t => {
    const { state, host, emit } = setup(t);
    const { personas, persona_descriptions: records } = host.powerUserSettings;
    personas[B] = personas[A];
    state.get = id => id ?? (Object.hasOwn(personas, state.active) ? state.active : Object.keys(personas)[0]);
    const writes = [];
    host.SlashCommandParser.commands['persona-lock'] = { callback: () => writes.push(state.active) };
    await tick(); // No gallery has been opened before the native delete.
    delete personas[C];
    await emit('delete', { avatarId: C });
    assert.equal(await current(), A);
    delete personas[A];
    delete records[A];
    delete host.chatMetadata.persona;
    assert.equal(await current(), ''); // The host is still saving the unlocked chat.
    await emit('delete', { avatarId: A });
    assert.equal(await current(), '');
    for (const lock of ['chat', 'character', 'default']) await assert.rejects(toggleLock(B, lock), /missing/);
    assert.deepEqual(writes, []);
    assert.deepEqual(state.requests, []);
    assert.equal(state.active, A);
    state.active = B;
    await emit('persona', B);
    assert.equal(await current(), B);
});

test('a delayed startup read cannot undo a manual choice or misidentify the next native deletion', async t => {
    const { state, host, stop, emit } = setup(t);
    stop();
    const initial = Promise.withResolvers();
    state.get = () => initial.promise;
    t.after(watchConnections());
    state.get = id => id ?? state.active;
    state.active = B;
    await emit('persona', B);
    initial.resolve(A);
    await tick();
    delete host.powerUserSettings.personas[A];
    await emit('delete', { avatarId: A });
    assert.equal(await current(), B);
    delete host.powerUserSettings.personas[B];
    await emit('delete', { avatarId: B });
    state.get = id => id ?? C;
    assert.equal(await current(), '');
    await activate(C);
    assert.equal(await current(), C);
    assert.equal(state.active, C);
});

test('empty settings do not trigger a startup persona-get warning', async t => {
    const { state, host, stop } = setup(t);
    stop();
    host.powerUserSettings.personas = {};
    state.get = t.mock.fn();
    t.after(watchConnections());
    await tick();
    assert.equal(state.get.mock.callCount(), 0);
});

test('only a long native title can be ignored for automatic selection', async t => {
    const { host, state, go } = setup(t);
    const title = '星'.repeat(301), records = host.powerUserSettings.persona_descriptions;
    records[B].title = title;
    Object.assign(records[C], { title, description: 42 });
    await go(1, B);
    await go('garden', C);
    records[A].title = title;
    host.extensionSettings = { personaManager: { cardInfo: { [A]: { notes: 42 } } } };
    await go(0, A);
    assert.deepEqual(state.selections.map(s => s.value), [B]);
    assert.equal(records[B].title, title);
    assert.equal(state.saves, 0);
});

test('no automatic guess for ambiguous connections, missing avatars or a broken explicit lock', async t => {
    const { host, state, go } = setup(t);
    const settings = host.powerUserSettings;
    settings.default_persona = C;
    settings.persona_descriptions[A].connections = [character('海.png')];
    settings.persona_descriptions[B].connections = [character('海.png'), group('garden')];
    await go(1, null);
    await go(0, 'missing.png');
    assert.equal(state.requests.length, 0);
    state.response = () => Response.json([A, C]);
    await go('garden', null);
    assert.equal(state.requests.length, 1);
    assert.deepEqual(state.selections, []);
});

for (const action of ['default', 'character link', 'reload', 'chat lock', 'new target']) {
    test('same-name lookup interrupted by ' + action, async t => {
        const { host, state, go, emit } = setup(t);
        const started = Promise.withResolvers(), wait = Promise.withResolvers();
        state.response = () => { started.resolve(); return wait.promise; };
        const selecting = go(1, B);
        await started.promise;
        if (action === 'default') {
            host.powerUserSettings.default_persona = A;
            await emit('lock', { type: 'default' });
        } else if (action === 'character link') {
            host.powerUserSettings.persona_descriptions[A].connections = [character('海.png')];
            await emit('lock', { type: 'character' });
        } else if (action === 'reload') await go(1, B);
        else if (action === 'chat lock') {
            host.chatMetadata.persona = A;
            await emit('lock', { type: 'chat' });
        } else await go('garden', A);
        wait.resolve(Response.json([A, B, C]));
        await selecting;
        assert.equal(state.active, ['default', 'character link', 'reload'].includes(action) ? B : A);
        assert.equal(state.requests.length, 1);
    });
}

// Exercise the real action and editor callbacks without a browser or the host's confirmation dialog.
function controls(t, nativeLoader) {
    const env = setup(t, nativeLoader), notices = [], native = [];
    class Element extends EventTarget {
        children = [];
        classList = { add() {}, remove() {} };
        append(...nodes) { this.children.push(...nodes); }
        contains(node) { return node === this || this.children.some(c => c.contains(node)); }
        setAttribute(key, value) { this[key] = value; }
        find(label) { return this['aria-label'] === label ? this : this.children.map(c => c.find(label)).find(Boolean); }
        close() { this.open = false; }
        showModal() { this.open = true; }
    }
    const previous = globalThis.document;
    globalThis.document = {
        body: new Element(), createElement: () => new Element(), createElementNS: () => new Element(),
        querySelector: selector => selector === '#sync_name_button' ? { click: () => native.push(env.state.active) } : null,
    };
    t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
    const ui = new Library({ text: key => key, readable: error => error.message }, () => {}, () => {});
    ui.active = ui.form.id = A;
    ui.form.user.name = '甲';
    ui.note = message => notices.push(message);
    ui.draw = () => {};
    ui.modal.showModal();
    ui.modal.append(ui.panel);
    const sync = () => {
        const menu = new Element();
        ui.popup = () => menu;
        actions(ui, A);
        return menu.find('sync');
    };
    return { ...env, ui, sync, native, notices };
}

for (const target of [1, 'garden']) {
    test('history sync waits for the native persona loader then allows a deliberate temporary identity: ' + target, async t => {
        const wait = Promise.withResolvers(), entered = Promise.withResolvers();
        const { host, state, ui, sync, go, notices, native } = controls(t, () => { entered.resolve(); return wait.promise; });
        host.name1 = host.powerUserSettings.personas[A] = host.powerUserSettings.personas[B] = '{{avatar}}$&';
        host.SlashCommandParser.commands['persona-sync'] = { callback: () => native.push(state.active) };
        ui.words.text = key => key === 'syncConfirm' ? 'Sync {{name}} · {{avatar}}?' : key;
        let confirm;
        ui.confirm = (message, _, action) => {
            assert.equal(message, 'Sync {{avatar}}$& · a.png?');
            confirm = action;
        };
        const loading = go(target, B, '第二章');
        await entered.promise;
        sync().onclick();
        assert.equal(confirm, undefined);
        assert.deepEqual(notices, ['syncPending']);
        assert.deepEqual(native, []);
        assert.ok(ui.modal.open);
        wait.resolve();
        await loading;
        // A deliberate temporary selection remains valid even though the chat lock points to B.
        sync().onclick();
        confirm();
        await tick();
        assert.deepEqual(native, [A]);
        assert.equal(host.chatMetadata.persona, B);
    });
}

test('a native reload during confirmation blocks sync, including nested chat changes, and detaching clears the guard', async t => {
    const one = Promise.withResolvers(), two = Promise.withResolvers();
    const queue = [one, two];
    const loader = () => queue.shift().promise;
    const { state, host, ui, sync, native, emit, notices, stop, listeners } = controls(t, loader);
    host.name1 = '甲';
    host.SlashCommandParser.commands['persona-sync'] = { callback: () => native.push(state.active) };
    let confirm;
    ui.confirm = (_message, _, action) => { confirm = action; };
    sync().onclick();
    const first = emit('chat', state.name);
    const second = emit('chat', state.name);
    two.resolve();
    await second;
    assert.ok(chatLoading());
    confirm();
    await tick();
    assert.deepEqual(native, []);
    assert.deepEqual(notices, ['syncPending']);
    state.name = 'other';
    assert.ok(!chatLoading());
    state.name = '第一章';
    assert.ok(chatLoading());
    stop();
    assert.ok(!chatLoading());
    assert.deepEqual([...listeners.get('chat')], [loader]);
    one.resolve();
    await first;
    assert.ok(!chatLoading());
});

test('a pending same-name selection cannot hand the old identity to history sync', async t => {
    const { state, go, ui, sync, native, notices } = controls(t);
    const started = Promise.withResolvers(), wait = Promise.withResolvers();
    state.response = () => { started.resolve(); return wait.promise; };
    const selecting = go(1, B);
    await started.promise;
    sync().onclick();
    await tick();
    wait.resolve(Response.json([A, B]));
    await selecting;
    assert.equal(state.active, B);
    assert.deepEqual(native, []);
    assert.ok(ui.modal.open);
    assert.ok(notices.includes('staleAction'));
});

for (const change of ['none', 'persona', 'chat', 'lock']) {
    test('legacy sync rechecks the menu after draft confirmation: ' + change, async t => {
        const { state, host, ui, sync, native } = controls(t);
        let confirm;
        ui.dirty = true;
        ui.confirm = (_, __, action) => { confirm = action; };
        sync().onclick();
        if (change === 'persona') state.active = B;
        if (change === 'chat') host.characterId = 1;
        if (change === 'lock') host.chatMetadata.persona = B;
        confirm();
        await tick();
        assert.deepEqual(native, change === 'none' ? [A] : []);
        assert.equal(ui.modal.open, change !== 'none');
    });
}

for (const change of ['none', 'cancel', 'persona', 'temporary name', 'chat', 'reload', 'pending']) {
    test('confirmed history sync uses the exact displayed identity and chat: ' + change, async t => {
        const { host, state, ui, sync, native, go } = controls(t);
        const calls = [];
        host.name1 = '甲$&';
        host.SlashCommandParser.commands['persona-sync'] = {
            callback: args => calls.push({ args, name: host.name1, id: state.active }),
        };
        ui.words.text = key => key === 'syncConfirm' ? 'Sync as {{name}}?' : key;
        let confirm;
        ui.confirm = (message, _, action) => {
            assert.equal(message, 'Sync as 甲$&?');
            confirm = action;
        };
        sync().onclick();
        await tick();
        assert.equal(typeof confirm, 'function');
        assert.deepEqual(calls, []);
        if (change === 'persona') state.active = B;
        if (change === 'temporary name') host.name1 = '临时姓名';
        if (change === 'chat') host.characterId = 1;
        if (change === 'reload') host.chatMetadata = { persona: A };
        const wait = Promise.withResolvers();
        state.response = () => wait.promise;
        const selecting = change === 'pending' && go(1, B);
        if (change !== 'cancel') confirm();
        await tick();
        wait.resolve(Response.json([A, B]));
        await selecting;
        assert.deepEqual(native, []);
        assert.deepEqual(calls, change === 'none' ? [{ args: { quiet: 'true' }, name: '甲$&', id: A }] : []);
        assert.equal(ui.modal.open, change !== 'none');
    });
}

test('token failures belong only to the same visible editor and unchanged text', async t => {
    const { host, ui, notices } = controls(t);
    for (const action of ['switch', 'edit', 'stay']) {
        const result = Promise.withResolvers();
        host.getTokenCountAsync = () => result.promise;
        const area = document.createElement('textarea');
        area.value = '旧正文';
        const row = editorTools(ui, area);
        ui.panel.append(row, area);
        row.find('tokens').onclick();
        await tick();
        if (action === 'switch') ui.panel.children = [];
        if (action === 'edit') area.value = '新正文';
        result.reject(Error('offline'));
        await tick();
        assert.deepEqual(notices, action === 'stay' ? ['failed'] : []);
    }
});
