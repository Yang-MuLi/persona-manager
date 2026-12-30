import test from 'node:test';
import assert from 'node:assert/strict';
import { chatLoading, checkRestore, connectedIds, connectionConflicts, guardRestore, hasPendingExtras, isRestoreConflict, onChatReady, pendingExtras, reconcileOwners, recoverExtras, reviewRestore, stillSameChat, unconfirmedSelection, watchConnections } from '../dist/connections.js';
import { activate, current, duplicate, favoriteIds, forgetFavorite, getItem, remember, remove, storePerson, syncCardInfo, toggleLock } from '../dist/host.js';
import { watchArtwork } from '../dist/main.js';
import { artwork, linkArtwork } from '../dist/art.js';
import { setImmediate as tick } from 'node:timers/promises';
import { actions, editorTools } from '../dist/management.js';
import { Library } from '../dist/library.js';

const reusable = 'Traveler (Persona).png';
test('pending indicators use only the current card and stop at the first eligible record', () => {
    const prefs = {}, ctx = { extensionSettings: { personaManager: prefs } };
    assert.equal(hasPendingExtras(ctx), false);
    const first = { favorite: true }, second = { token: 'two' };
    let unrelated = 0;
    const rows = prefs.unlinked = {
        empty: [null, 1, 'x', []], wrong: true, [reusable]: [null, first, second],
        get more() { unrelated++; return [second]; },
    };
    assert.equal(hasPendingExtras(ctx, reusable), true);
    assert.equal(hasPendingExtras(ctx, 'unknown'), false);
    assert.equal(hasPendingExtras(ctx), true);
    assert.equal(unrelated, 0);
    assert.deepEqual(pendingExtras(ctx), [{ id: reusable, entry: first }, { id: reusable, entry: second }, { id: 'more', entry: second }]);
    assert.equal(unrelated, 1);
    rows[reusable].length = 0;
    assert.equal(hasPendingExtras(ctx, reusable), false);
    assert.equal(hasPendingExtras(ctx), true);
    delete rows.more;
    assert.equal(hasPendingExtras(ctx), false);
});

test('pending checks agree with review for own enumerable IDs, duplicates and replaced lists', () => {
    const prefs = {}, ctx = { extensionSettings: { personaManager: prefs } };
    const entry = { cardInfo: { notes: 'kept' } };
    const rows = Object.create({ inherited: [entry] });
    Object.defineProperty(rows, 'hidden', { value: [entry] });
    Object.defineProperty(rows, '__proto__', { enumerable: true, value: [entry, entry] });
    for (const data of [rows, { constructor: [entry] }, null, {}, { '': [{}] }]) {
        prefs.unlinked = data;
        const list = pendingExtras(ctx);
        assert.equal(hasPendingExtras(ctx), !!list.length);
        for (const id of ['inherited', 'hidden', '__proto__', 'constructor', '']) {
            assert.equal(hasPendingExtras(ctx, id), list.some(row => row.id === id));
        }
    }
});

test('single-card checks only build a favorite index on a real ownership change', () => {
    let scans = 0;
    const favorites = ['one.png', reusable, 'two.png', 'one.png'];
    Object.defineProperty(favorites, Symbol.iterator, { value() {
        scans++;
        return Array.prototype.values.call(this);
    } });
    const prefs = { favorites, owners: { [reusable]: 'owned' }, cardInfo: { [reusable]: { notes: 'N' } } };
    const ctx = { extensionSettings: { personaManager: prefs }, powerUserSettings: {
        personas: { [reusable]: 'A' }, persona_descriptions: { [reusable]: { pmxIdentity: 'owned' } },
    } };
    reconcileOwners(ctx, [reusable], 'write');
    assert.equal(scans, 0);
    assert.equal(prefs.favorites, favorites);
    ctx.powerUserSettings.persona_descriptions[reusable] = { pmxIdentity: 'other' };
    reconcileOwners(ctx, [reusable], 'verify');
    assert.equal(scans, 1);
    assert.deepEqual(prefs.favorites, ['one.png', 'two.png']);
    assert.equal(pendingExtras(ctx)[0].entry.favorite, true);
    ctx.powerUserSettings.persona_descriptions[reusable] = { pmxIdentity: 'owned' };
    reconcileOwners(ctx, [reusable], 'verify');
    assert.deepEqual(prefs.favorites, ['one.png', 'two.png', reusable]);
    assert.deepEqual(prefs.cardInfo[reusable], { notes: 'N' });
    assert.equal(hasPendingExtras(ctx), false);
});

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
    assert.deepEqual(prefs, { favorites: [plain], owners: { [plain]: other }, ownerNames: { [plain]: 'N' }, cardInfo: {}, illustrations: {},
        unlinked: { [id]: [{ token, ownerName: 'N', favorite: true, cardInfo: { notes: 'old' }, illustration: { key: 'old' } }] } });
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
    const irrelevant = new Blob([JSON.stringify({ personas: {}, persona_descriptions: {} })]);
    host.extensionSettings = { personaManager: { unlinked: { [stock]: [{ cardInfo: privateInfo }] } } };
    await checkRestore(host, irrelevant);
    assert.deepEqual(pendingExtras(host), [{ id: stock, entry: { cardInfo: privateInfo } }]);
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
    await checkRestore(host, irrelevant);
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

function setup(t, nativeLoader, warnMultiple, warnStale, warnSwitch) {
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
            PERSONA_LOCK_CHANGED: 'lock', PERSONA_SELECTION_REQUESTED: 'choose', PERSONA_UPDATED: 'edit',
            PERSONA_RENAMED: 'renamed', SETTINGS_UPDATED: 'saved' },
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
    const stop = watchConnections(warnMultiple, warnStale, warnSwitch);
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

const nativeBackup = (id, name, row) => new Blob([JSON.stringify({
    personas: { [id]: name }, persona_descriptions: row ? { [id]: row } : {},
})]);

function restoreInput(t) {
    const input = Object.assign(new EventTarget(), { files: [] });
    const previous = globalThis.document;
    globalThis.document = { querySelector: selector => selector === '#personas_restore_input' ? input : null };
    t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
    return input;
}

test('a quicker second restore, picker cancellation and a reload cannot occupy a missing description', async t => {
    const { host, emit, state, stop } = setup(t);
    const input = restoreInput(t), id = 'pending.png';
    host.extensionSettings = {};
    const settings = host.powerUserSettings;
    const row = { description: 'Original', title: 'First', depth: 8 };
    const source = nativeBackup(id, 'River', row);
    input.files = [source];
    const stopArt = watchArtwork();
    t.after(stopArt);
    input.dispatchEvent(new Event('change'));
    await tick();
    assert.equal(input.dispatchEvent(new Event('click', { cancelable: true })), false);
    settings.personas[id] = 'River';
    input.files = [nativeBackup(A, '甲', {})];
    input.dispatchEvent(new Event('change'));
    input.files = [];
    input.dispatchEvent(new Event('cancel'));
    input.dispatchEvent(new Event('change'));
    await tick();
    assert.deepEqual(host.extensionSettings.personaManager.pendingRestore, [id]);
    const legacy = 'older.png';
    settings.personas[legacy] = 'Older';
    await checkRestore(host, nativeBackup(legacy, 'Older'));
    const old = getItem(legacy);
    await storePerson(legacy, { ...old.user, notes: 'intentional' }, '', null, old);
    assert.equal(getItem(legacy).user.notes, 'intentional');
    stop();
    host.extensionSettings = structuredClone(host.extensionSettings);
    t.after(watchConnections());
    const partial = getItem(id);
    await assert.rejects(storePerson(id, { ...partial.user, notes: 'draft' }, '', null, partial), /restorePending/);
    await assert.rejects(activate(id), /restorePending/);
    await assert.rejects(duplicate(id), /restorePending/);
    await assert.rejects(remove(A), /restorePending/);
    assert.equal(state.active, A);
    assert.equal(Object.hasOwn(settings.persona_descriptions, id), false);
    assert.equal(input.dispatchEvent(new Event('click', { cancelable: true })), true);
    await checkRestore(host, source);
    settings.persona_descriptions[id] = row;
    await emit('saved');
    assert.equal(host.extensionSettings.personaManager.pendingRestore, undefined);
    guardRestore(host, A, 'delete');
    assert.equal(getItem(id).user.body, 'Original');
    assert.equal(getItem(id).user.depth, 8);
    await assert.rejects(storePerson(id, { ...partial.user, notes: 'draft' }, '', null, partial), /conflict/);
});

test('an invalid file can be retried immediately and detached observers cannot publish late classifications', async t => {
    const { host } = setup(t);
    const input = restoreInput(t);
    host.extensionSettings = {};
    const stop = watchArtwork();
    input.files = [new Blob(['junk'])];
    input.dispatchEvent(new Event('change'));
    await tick();
    assert.equal(input.dispatchEvent(new Event('click', { cancelable: true })), true);
    const read = Promise.withResolvers();
    input.files = [{ text: () => read.promise }];
    input.dispatchEvent(new Event('change'));
    stop();
    read.resolve(await nativeBackup('new.png', 'New', { description: 'Should be ignored' }).text());
    await tick();
    assert.deepEqual(host.extensionSettings, {});
});

for (const variant of ['native selection', 'existing name', 'edited', 'extra field', 'connected', 'other file', 'deleted and recreated']) {
    test('only a verified new native empty row can yield to its own original: ' + variant, async t => {
        const { host, emit, state } = setup(t);
        const input = restoreInput(t), id = 'incoming.png';
        const settings = host.powerUserSettings;
        host.extensionSettings = { personaManager: {} };
        if (variant === 'existing name') settings.personas[id] = 'River';
        const source = nativeBackup(id, 'River', { description: 'Original' });
        input.files = [source];
        await checkRestore(host, source);
        settings.personas[id] = 'River';
        settings.persona_description = '';
        host.name1 = 'River';
        const blank = { description: '', position: 0, depth: 2, role: 0, lorebook: '', connections: [], title: '' };
        if (variant === 'deleted and recreated') await emit('delete', { avatarId: id });
        settings.persona_descriptions[id] = blank;
        if (variant === 'edited') await emit('edit', id);
        if (variant === 'extra field') blank.other = 'retained';
        if (variant === 'connected') blank.connections.push(character('海.png'));
        if (variant === 'other file') input.files = [nativeBackup(id, 'River', {})];
        state.active = id;
        await emit('persona', id);
        assert.equal(settings.persona_descriptions[id], variant === 'native selection' ? undefined : blank);
        assert.equal(unconfirmedSelection.has(settings), variant === 'native selection');
        assert.equal(state.saves, 0);
    });
}

test('a previously occupied ID retains the marked name after a temporary row and a late second restore', async t => {
    const { host, state } = setup(t);
    const id = reusable, settings = host.powerUserSettings;
    const entry = { token: 'old', cardInfo: privateInfo, illustration: picture, favorite: true };
    host.extensionSettings = { personaManager: { unlinked: { [id]: [entry] } } };
    settings.personas[id] = 'Winter';
    settings.persona_descriptions[id] = {};
    const first = { description: 'Spring text', pmxIdentity: 'old' };
    await checkRestore(host, nativeBackup(id, 'Spring', first));
    assert.equal(isRestoreConflict(host, id), false);
    delete settings.personas[id];
    delete settings.persona_descriptions[id];
    await checkRestore(host, nativeBackup(id, 'Autumn', { description: 'Autumn text' }));
    settings.personas[id] = 'Autumn';
    settings.persona_descriptions[id] = { ...first };
    host.extensionSettings = structuredClone(host.extensionSettings);
    reconcileOwners(host);
    assert.equal(isRestoreConflict(host, id), true);
    assert.equal(getItem(id).user.notes, undefined);
    assert.equal(artwork(id), undefined);
    assert.deepEqual(favoriteIds(), []);
    assert.equal(pendingExtras(host).length, 1);
    const stale = reviewRestore(host, id);
    settings.persona_descriptions[id].description = 'Corrected';
    assert.throws(stale, /staleAction/);
    const reviewed = reviewRestore(host, id);
    reviewed();
    assert.throws(reviewed, /staleAction/);
    assert.equal(state.saves, 1);
    assert.equal(isRestoreConflict(host, id), false);
    assert.equal(getItem(id).user.notes, undefined);
    assert.equal(settings.persona_descriptions[id].pmxIdentity, undefined);
    assert.equal(settings.persona_descriptions[id].description, 'Corrected');
    assert.equal(pendingExtras(host).length, 1);
});

test('a legitimate rename updates account evidence and a repacked wrong-name restore stays in review', async t => {
    const { host, emit } = setup(t);
    host.extensionSettings = { personaManager: {} };
    const settings = host.powerUserSettings;
    remember({ cardInfo: { [A]: privateInfo } }, A);
    settings.personas[A] = 'After rename';
    await emit('renamed', { avatarId: A, oldName: '甲', newName: 'After rename' });
    assert.equal(host.extensionSettings.personaManager.ownerNames[A], 'After rename');
    settings.persona_descriptions[A] = structuredClone(settings.persona_descriptions[A]);
    reconcileOwners(host);
    assert.equal(getItem(A).user.notes, privateInfo.notes);
    const row = structuredClone(settings.persona_descriptions[A]);
    delete settings.personas[A];
    delete settings.persona_descriptions[A];
    reconcileOwners(host);
    await checkRestore(host, nativeBackup(A, 'Someone else', row));
    settings.personas[A] = 'Someone else';
    settings.persona_descriptions[A] = row;
    assert.equal(isRestoreConflict(host, A), true);
    assert.equal(getItem(A).user.notes, undefined);
    assert.equal(pendingExtras(host)[0].entry.ownerName, 'After rename');
    remember({ favorites: [A] }, A);
    const marker = row.pmxIdentity;
    assert.equal(isRestoreConflict(host, A), true);
    reviewRestore(host, A)();
    assert.equal(row.pmxIdentity, marker);
    assert.deepEqual(favoriteIds(), [A]);
    assert.equal(pendingExtras(host).length, 1);
});

test('a conflicting body filling a name-only record requires review even without any old extras', async t => {
    const { host } = setup(t);
    host.extensionSettings = {};
    delete host.powerUserSettings.persona_descriptions[A];
    const row = { description: 'Text for another person', title: 'Their title' };
    await checkRestore(host, nativeBackup(A, 'Other name', row));
    host.powerUserSettings.persona_descriptions[A] = row;
    assert.equal(isRestoreConflict(host, A), true);
    const check = reviewRestore(host, A);
    host.powerUserSettings.persona_descriptions[A] = { ...row };
    assert.throws(check, /staleAction/);
    reviewRestore(host, A)();
    assert.equal(isRestoreConflict(host, A), false);
});

for (const early of [true, false]) {
    test('a silent unnamed avatar needs review without overwriting its existing row, rendered early: ' + early, async t => {
        const { host, state, emit } = setup(t);
        host.extensionSettings = {};
        const settings = host.powerUserSettings, id = 'unregistered.png';
        const blank = { description: '', position: 0, depth: 2, role: 0, lorebook: '', title: '' };
        function render() {
            settings.personas[id] = '[Unnamed Persona]';
            settings.persona_descriptions[id] = blank;
        }
        if (early) render();
        await checkRestore(host, nativeBackup(id, 'Lake', { description: 'Lake body' }));
        if (!early) render();
        assert.equal(isRestoreConflict(host, id), true);
        assert.equal(settings.persona_descriptions[id], blank);
        assert.equal(state.saves, 0);
        reviewRestore(host, id)();
        await emit('saved');
        assert.equal(isRestoreConflict(host, id), false);
        assert.equal(settings.persona_descriptions[id], blank);
        assert.equal(settings.personas[id], '[Unnamed Persona]');
    });
}

function copying(t) {
    const { host, state, emit } = setup(t);
    host.eventTypes.PERSONA_CREATED = 'create';
    host.extensionSettings = { personaManager: {} };
    t.after(watchArtwork());
    remember({ cardInfo: { [A]: privateInfo } }, A);
    linkArtwork(A, picture);
    const { personas, persona_descriptions: rows } = host.powerUserSettings;
    const register = id => {
        personas[id] = '甲';
        rows[id] = { description: '甲' };
        return () => emit('create', { avatarId: id, duplicatedFromAvatarId: A, name: '甲', description: '甲', title: '' });
    };
    return { host, state, emit, rows, register, prefs: () => host.extensionSettings.personaManager };
}

test('a late copy event retains the favorite and fills only unedited fields, including after the command returns', async t => {
    const { host, register, prefs } = copying(t);
    const id = 'copy.png';
    host.SlashCommandParser.commands['persona-duplicate'] = { callback: async () => {
        const announce = register(id);
        remember({ favorites: [id] }, id);
        const item = getItem(id);
        await storePerson(id, { ...item.user, notes: 'mine' }, '', null, item);
        await announce();
        return id;
    } };
    assert.equal(await duplicate(A), id);
    assert.deepEqual(favoriteIds(), [id]);
    assert.deepEqual(prefs().cardInfo[id], { notes: 'mine', tags: ['one'] });
    assert.notEqual(prefs().cardInfo[id].tags, privateInfo.tags);
    assert.deepEqual(artwork(id), picture);
    assert.deepEqual(prefs().cardInfo[A], privateInfo);
});

test('clearing notes and tags while a copy uploads cannot bring them back or affect another copy', async t => {
    const { register, prefs } = copying(t);
    const announce = register(B);
    for (const patch of [privateInfo, { notes: '', tags: [] }]) {
        const item = getItem(B);
        await storePerson(B, { ...item.user, ...patch }, '', null, item);
    }
    await announce();
    assert.equal(prefs().cardInfo[B], undefined);
    await register(C)();
    assert.deepEqual(prefs().cardInfo[C], privateInfo);
});

test('a manual link survives a late copy event or a write during module loading, without a second save', async t => {
    const { host, state, register, prefs } = copying(t);
    for (const id of [B, C]) {
        const announce = register(id);
        const pending = id === C && announce();
        const entry = { favorite: true, cardInfo: { notes: 'mine', tags: ['two'] }, illustration: { ...picture, key: 'cd'.repeat(16) } };
        prefs().unlinked = { [stock]: [entry] };
        recoverExtras(host, stock, entry, id);
        const saves = state.saves;
        await (pending || announce());
        assert.equal(state.saves, saves);
        assert.ok(favoriteIds().includes(id));
        assert.deepEqual(prefs().cardInfo[id], entry.cardInfo);
        assert.deepEqual(artwork(id), entry.illustration);
    }
});

test('a copy cannot inherit from a replacement source or write to a replacement target', async t => {
    const { register, rows, prefs } = copying(t);
    const late = register(B);
    const pending = register(C)();
    rows[C] = { ...rows[C] };
    await pending;
    rows[A] = { description: 'replacement' };
    remember({ cardInfo: { [A]: { notes: 'unrelated' } } }, A);
    linkArtwork(A, picture);
    await late();
    for (const id of [B, C]) {
        assert.equal(prefs().cardInfo[id], undefined);
        assert.equal(artwork(id), undefined);
    }
});

for (const how of ['auto', 'manual', 'saved', 'star']) {
    test('a delayed deletion cannot clear the following owner of the same filename: ' + how, async t => {
        const { host, state, rows, prefs, emit } = copying(t);
        const entry = { token: 'returning', favorite: true, cardInfo: { notes: 'kept', tags: ['two'] }, illustration: picture };
        const { personas } = host.powerUserSettings;
        delete personas[A];
        delete rows[A];
        // The previous account's entry must survive, even if the live and deleted names match.
        prefs().unlinked = { [A]: [entry] };
        personas[A] = '甲';
        rows[A] = how === 'auto' ? { pmxIdentity: entry.token } : {};
        if (how === 'auto') getItem(A);
        if (how === 'manual') recoverExtras(host, A, entry, A);
        if (how === 'saved') remember({ cardInfo: { [A]: { notes: 'new' } } }, A);
        if (how === 'star') remember({ favorites: [A] }, A);
        const before = structuredClone(prefs());
        assert.equal(before.owners[A], rows[A].pmxIdentity);
        assert.ok(before.owners[A]);
        const saves = state.saves;
        await emit('delete', { avatarId: A, name: '甲' });
        assert.deepEqual(prefs(), before);
        assert.equal(state.saves, saves);
    });
}

test('deleting while the gallery is open removes just the newly detached entry, once', async t => {
    const { host, state, rows, prefs, emit } = copying(t);
    const archived = { token: 'older', cardInfo: { notes: 'archived' } };
    prefs().unlinked = { [A]: [archived] };
    remember({ favorites: [A] }, A);
    const backup = structuredClone(rows[A]);
    delete host.powerUserSettings.personas[A];
    delete rows[A];
    assert.deepEqual(favoriteIds(), []);
    assert.equal(pendingExtras(host).length, 2);
    const saves = state.saves;
    await emit('delete', { avatarId: A, name: '甲' });
    await emit('delete', { avatarId: A, name: '甲' });
    assert.deepEqual(pendingExtras(host), [{ id: A, entry: archived }]);
    assert.equal(state.saves, saves + 1);
    host.powerUserSettings.personas[A] = '甲';
    rows[A] = backup;
    assert.equal(getItem(A).user.notes, undefined);
    assert.deepEqual(favoriteIds(), []);
    assert.equal(artwork(A), undefined);
});

test('an owner detached at startup is never discarded as part of a later deletion', async t => {
    const { host, rows, emit, prefs } = copying(t);
    delete host.powerUserSettings.personas[A];
    delete rows[A];
    reconcileOwners(host);
    const before = structuredClone(prefs().unlinked);
    assert.equal(before[A][0].cardInfo.notes, privateInfo.notes);
    await emit('delete', { avatarId: A, name: '甲' });
    assert.deepEqual(prefs().unlinked, before);
});

for (const change of [{ lorebook: 'other' }, { position: 4 }, { depth: 7 }, { role: 2 }]) {
    test('copy notification cannot match a new source differing only in ' + Object.keys(change)[0], async t => {
        const { rows, register, prefs } = copying(t);
        const finish = register(B);
        rows[A] = { description: '甲', ...change };
        remember({ cardInfo: { [A]: { notes: 'not the parent' } } }, A);
        linkArtwork(A, picture);
        await finish();
        assert.equal(prefs().cardInfo[B], undefined);
        assert.equal(artwork(B), undefined);
    });
}

test('even a byte-identical replacement added after the copy cannot pass on its private data', async t => {
    const { host, rows, register, prefs } = copying(t);
    const { personas } = host.powerUserSettings;
    const copy = 'late.png';
    const finish = register(copy);
    delete personas[A];
    delete rows[A];
    personas[A] = '甲';
    rows[A] = { description: '甲' };
    remember({ cardInfo: { [A]: { notes: 'unrelated' } } }, A);
    linkArtwork(A, picture);
    await finish();
    assert.equal(prefs().cardInfo[copy], undefined);
    assert.equal(artwork(copy), undefined);
    await register('new.png')();
    assert.equal(prefs().cardInfo['new.png'].notes, 'unrelated');
    assert.deepEqual(artwork('new.png'), picture);
});

test('a command with no creation event still removes stale extras from a reused ID', async t => {
    const { host, register, prefs } = copying(t);
    const id = 'copy.png';
    prefs().favorites = [id];
    prefs().cardInfo[id] = { notes: 'unrelated' };
    prefs().illustrations[id] = picture;
    host.SlashCommandParser.commands['persona-duplicate'] = { callback: () => { register(id); return id; } };
    await duplicate(A);
    assert.deepEqual(favoriteIds(), []);
    assert.deepEqual(prefs().cardInfo[id], privateInfo);
    assert.equal(artwork(id), undefined);
});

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

// 1.20.2 先替换 user_avatar，等角色开场白或群聊重载结束，才广播此时的头像。
async function duringGreeting(t, target = 1, autoLock = false, warnSwitch) {
    const session = setup(t, () => {}, undefined, undefined, warnSwitch);
    const { state, host, go, emit } = session;
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    host.powerUserSettings.persona_auto_lock = autoLock;
    host.SlashCommandParser.commands['persona-set'].callback = async (args, value) => {
        if (state.active === value) return;
        state.active = value;
        host.name1 = host.powerUserSettings.personas[value];
        state.selections.push({ args, value });
        if (autoLock && host.chatMetadata.persona !== value) {
            host.chatMetadata.persona = value;
            await emit('lock', { type: 'chat' });
        }
        if (value === B) {
            entered.resolve();
            await resume.promise;
        }
        await emit('persona', state.active);
    };
    if (autoLock) host.powerUserSettings.persona_descriptions[B].connections = [
        target === 1 ? character('海.png') : group(target),
    ];
    const opening = go(target, autoLock ? null : B);
    await entered.promise;
    assert.equal(await current(), '');
    return { ...session, finish: async () => { resume.resolve(); await opening; } };
}

for (const target of [1, 'garden']) {
    for (const auto of [false, true]) {
        test('same-name return while a greeting redraws rechecks the original lock: ' + target + '/' + auto, async t => {
            const { state, host, go, finish } = await duringGreeting(t, target, auto);
            await go(0, A);
            await finish();
            assert.equal(await current(), A);
            assert.equal(state.active, A);
            assert.deepEqual(state.selections.map(s => s.value), [B, A]);
            assert.deepEqual(host.chatMetadata, { persona: A });
            assert.equal(state.requests.length, 2);
            assert.equal(state.saves, 0);
        });
    }
}

for (const id of [A, B]) {
    test('the pending identity reminder applies only while the overlapping target differs: ' + id, async t => {
        const reminders = [];
        const { go, finish } = await duringGreeting(t, 1, false, valid => reminders.push(valid));
        assert.equal(reminders.length, 0);
        await go(0, id);
        await go(0, id);
        assert.deepEqual(reminders.map(valid => valid()), id === A ? [true] : []);
        await finish();
        assert.ok(reminders.every(valid => !valid()));
    });
}

for (const action of ['manual', 'reselect', 'temporary name', 'lock', 'unmount', 'same lock', 'reload', 'new target', 'left', 'avatar gone']) {
    test('a late greeting respects the latest choice: ' + action, async t => {
        const { state, host, emit, go, finish, stop } = await duringGreeting(t);
        await go(0, action === 'same lock' ? B : A);
        if (action === 'manual') {
            state.active = C;
            await emit('persona', C);
        } else if (action === 'reselect') await activate(B);
        else if (action === 'temporary name') host.name1 = '临时昵称';
        else if (action === 'lock') {
            host.chatMetadata.persona = B;
            await emit('lock', { type: 'chat' });
        } else if (action === 'unmount') stop();
        else if (action === 'reload') await go(0, A);
        else if (action === 'new target') await go('garden', C);
        else if (action === 'left') await go(null, null, '');
        else if (action === 'avatar gone') state.response = () => Response.json([B, C]);
        await finish();
        const expected = action === 'manual' || action === 'new target' ? C : action === 'reload' ? A : B;
        assert.equal(state.active, expected);
        if (action === 'temporary name') assert.equal(host.name1, '临时昵称');
        assert.deepEqual(state.selections.map(s => s.value), action === 'reload' ? [B, A] : action === 'new target' ? [B, C] : [B]);
        assert.equal(state.saves, 0);
    });
}

for (const manual of [B, C]) {
    test('a choice made during a greeting belongs to that visit only: ' + manual, async t => {
        const { state, go, finish } = await duringGreeting(t);
        await go(0, A);
        await activate(manual);
        assert.equal(await current(), manual);
        await go('garden', A);
        await finish();
        assert.equal(await current(), A);
        assert.equal(state.selections.at(-1).value, A);
        assert.equal(state.requests.length, 2);
    });
}

test('the previous persona-get is cancellable until the host starts the greeting', async t => {
    const { state, go } = setup(t);
    const lookup = Promise.withResolvers(), entered = Promise.withResolvers();
    state.get = id => {
        if (id !== B) return id ?? state.active;
        entered.resolve();
        return lookup.promise;
    };
    const old = go(1, B);
    await entered.promise;
    await go('garden', C);
    assert.equal(state.active, C);
    lookup.resolve(B);
    await old;
    assert.deepEqual(state.selections.map(s => s.value), [C]);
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

for (const target of [1, 'garden']) {
    test('same-name auto-lock can retain the current connected or default avatar without setting it again: ' + target, async t => {
        const { host, state, go, emit } = setup(t);
        const settings = host.powerUserSettings;
        settings.persona_auto_lock = true;
        if (target === 1) settings.persona_descriptions[A].connections = [character('海.png')];
        else settings.default_persona = A;
        const commands = [];
        host.SlashCommandParser.commands['persona-lock'] = { callback: async (args, value) => {
            commands.push([args.type, value]);
            host.chatMetadata.persona = state.active;
            await emit('lock', { type: 'chat' });
        } };
        await go(target, null);
        await emit('chat', state.name);
        assert.deepEqual(commands, [['chat', 'on']]);
        assert.deepEqual(state.selections, []);
        assert.equal(host.chatMetadata.persona, A);
    });
}

test('same-name auto-lock rechecks the preference after the final asynchronous avatar read', async t => {
    const { host, state, go } = setup(t);
    const settings = host.powerUserSettings;
    settings.persona_auto_lock = true;
    settings.default_persona = A;
    const waiting = Promise.withResolvers(), read = Promise.withResolvers();
    let writes = 0;
    host.SlashCommandParser.commands['persona-lock'] = { callback: () => { writes++; } };
    state.response = () => {
        state.get = () => { waiting.resolve(); return read.promise; };
        return Response.json([A]);
    };
    const switching = go(1, null);
    await waiting.promise;
    settings.persona_auto_lock = false;
    read.resolve(A);
    await switching;
    assert.equal(writes, 0);
    assert.equal(host.chatMetadata.persona, undefined);
});

for (const order of ['before', 'after']) {
    for (const move of ['same title', 'return', 'manual', 'ordinary']) {
        test('a native async choice remains scoped to its own question: ' + move + ' / ' + order, async t => {
            let ask, question;
            const { host, go, state, emit } = setup(t, () => ask?.());
            const settings = host.powerUserSettings;
            settings.persona_allow_multi_connections = true;
            settings.persona_descriptions[A].connections = settings.persona_descriptions[B].connections = [character('海.png')];
            const reached = Promise.withResolvers(), reply = Promise.withResolvers();
            const answer = async data => { reached.resolve(); data.selected = await reply.promise; };
            if (order === 'before') host.eventSource.makeFirst('choose', answer);
            else host.eventSource.on('choose', answer);
            ask = () => {
                ask = null;
                question = { personas: [A, B], connection: character('海.png'), selected: undefined };
                return emit('choose', question);
            };
            const first = go(1, null, 'Second');
            await reached.promise;
            if (move === 'same title') await go('garden', C, 'Second');
            if (move === 'return') {
                await go(0, A);
                await go(1, null, 'Second');
            }
            if (move === 'manual') {
                state.active = A;
                await emit('persona', A);
            }
            reply.resolve(B);
            await first;
            assert.equal(question.selected, move === 'ordinary' ? B : null);
            assert.deepEqual(question.personas, [A, B]);
            if (move === 'same title') assert.deepEqual([state.active, host.chatMetadata.persona], [C, C]);
        });
    }
}

for (const variant of ['explicit candidate', 'unavailable', 'different chat', 'no default']) {
    test('a stale choice preserves the current lock where possible and warns only on a possible native fallback: ' + variant, async t => {
        let ask;
        const warnings = [];
        const { host, go, emit, state } = setup(t, () => ask?.(), undefined, check => warnings.push(check));
        const settings = host.powerUserSettings;
        settings.persona_auto_lock = true;
        settings.persona_allow_multi_connections = true;
        if (variant !== 'no default') settings.default_persona = B;
        const request = { personas: [A, variant === 'explicit candidate' ? C : B], connection: character('海.png'), selected: undefined };
        const waiting = Promise.withResolvers(), reply = Promise.withResolvers();
        host.eventSource.on('choose', async data => { waiting.resolve(); data.selected = await reply.promise; });
        ask = () => { ask = null; return emit('choose', request); };
        const old = go(1, null, 'Second');
        await waiting.promise;
        await go('garden', C, variant === 'different chat' ? 'Third' : 'Second');
        reply.resolve(A);
        await old;
        assert.equal(request.selected, variant === 'explicit candidate' ? C : null);
        assert.equal(warnings.length, variant === 'unavailable' ? 1 : 0);
        assert.equal(settings.default_persona, variant === 'no default' ? undefined : B);
        if (warnings.length) {
            assert.ok(warnings[0]());
            await go(0, A, 'Fourth');
            assert.equal(warnings[0](), false);
        }
        assert.equal(state.saves, 0);
    });
}

test('a multi-persona check stops at the second match while the menu can still list every link', async t => {
    const warnings = [];
    const { host, state, go } = setup(t, undefined, current => warnings.push(current));
    const prefs = host.powerUserSettings;
    prefs.persona_allow_multi_connections = true;
    const rows = prefs.persona_descriptions;
    rows[A].connections = rows[B].connections = [character('海.png')];
    let reads = 0;
    rows[C] = { get connections() { reads++; return [character('海.png')]; } };
    await go(1, null);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0]());
    assert.equal(reads, 0);
    assert.deepEqual(connectedIds(host), [A, B, C]);
    assert.equal(reads, 1);
    assert.deepEqual(state.selections, []);
});

test('a delayed reminder rechecks the two candidates directly and rescans only when they change', async t => {
    const warnings = [];
    const { host, go } = setup(t, undefined, current => warnings.push(current));
    const prefs = host.powerUserSettings;
    prefs.persona_allow_multi_connections = true;
    const rows = prefs.persona_descriptions;
    for (const id of [A, B, C]) rows[id].connections = [character('海.png')];
    let scans = 0;
    prefs.persona_descriptions = new Proxy(rows, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } });
    await go(1, null);
    assert.ok(warnings[0]());
    assert.equal(scans, 1);
    rows[A].connections = [];
    assert.ok(warnings[0](), 'two other candidates remain');
    assert.equal(scans, 2);
    delete prefs.personas[B];
    assert.ok(!warnings[0]());
    assert.equal(scans, 3);
});

test('missed same-name choices warn once without selecting, writing or loading avatars', async t => {
    const warnings = [];
    const { host, state, go, emit, stop } = setup(t, undefined, current => warnings.push(current));
    const prefs = host.powerUserSettings;
    prefs.default_persona = C;
    prefs.persona_allow_multi_connections = true;
    for (const key of [B, C]) prefs.persona_descriptions[key].connections = [character('海.png'), group('garden')];
    await go(1, null);
    assert.ok(warnings[0]());
    await emit('chat', state.name);
    await go(1, null);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0](), 'the same target reloading while translations load still needs the reminder');
    await go('garden', null);
    assert.ok(!warnings[0]());
    assert.ok(warnings[1]());
    await emit('persona', B);
    assert.ok(!warnings[1]());
    await go(1, null);
    stop();
    assert.ok(!warnings[2]());
    assert.deepEqual([state.selections, state.requests, state.saves, host.chatMetadata], [[], [], 0, {}]);
});

test('ordinary chats, native prompts, manual choices, chat locks and exclusive conflicts stay silent', async t => {
    let count = 0, before;
    const { host, state, go, emit } = setup(t, () => before?.(), () => count++);
    const prefs = host.powerUserSettings;
    for (const key of [B, C]) prefs.persona_descriptions[key].connections = [character('海.png'), group('garden')];
    await go(1, null);
    prefs.persona_allow_multi_connections = true;
    await go('garden', A);
    await go(1, null, '第二章');
    before = () => emit('choose', { personas: [B, C] });
    await go('garden', null, '第二章');
    before = () => emit('persona', B);
    await go(1, null, '第二章');
    assert.deepEqual([count, state.selections, state.requests, state.saves], [0, [], [], 0]);
});

// 旧聊天先发 CHAT_CHANGED，等头像时被新聊天超车。精确控制回执，不依赖计时器。
async function overlappingChats(t) {
    const started = Promise.withResolvers(), resume = Promise.withResolvers(), ready = [];
    const session = setup(t, name => {
        if (name !== '序章') return;
        started.resolve();
        return resume.promise;
    });
    const { host, go, state, emit } = session;
    const control = new AbortController();
    onChatReady(host.eventSource, control.signal, ctx => ready.push(ctx.getCurrentChatId()));
    t.after(() => control.abort());
    const old = go(0, A, '序章');
    await started.promise;
    assert.equal(chatLoading(), true);
    state.active = B;
    await go(1, B, '新章');
    await emit('persona', B);
    assert.equal(chatLoading(), false);
    return { ...session, ready, finish: async () => { resume.resolve(); await old; } };
}

for (const target of [0, 'garden']) {
    test('an old avatar response cannot erase the next same-name handoff: ' + target, async t => {
        const { host, state, go, finish, ready } = await overlappingChats(t);
        const groupChat = typeof target === 'string';
        if (groupChat) host.powerUserSettings.persona_descriptions[C].connections = [group(target)];
        await finish();
        assert.deepEqual(ready, ['新章']);
        await go(target, groupChat ? null : C, '新章');
        assert.equal(state.active, C);
        assert.deepEqual(state.selections, [{ args: { mode: 'lookup' }, value: C }]);
        assert.equal(state.requests.length, 1);
        assert.deepEqual(host.chatMetadata, groupChat ? {} : { persona: C });
        assert.deepEqual(ready, ['新章', '新章']);
        assert.equal(state.saves, 0);
    });
}

for (const manual of [false, true]) {
    test('a late chat response respects a pending lock check and subsequent manual selection: ' + manual, async t => {
        const { state, host, go, emit, finish, ready } = await overlappingChats(t);
        const started = Promise.withResolvers(), result = Promise.withResolvers();
        state.response = () => { started.resolve(); return result.promise; };
        const switching = go(0, C, '新章');
        await started.promise;
        await finish();
        assert.deepEqual(ready, ['新章', '新章']);
        const signal = state.requests[0].init.signal;
        assert.equal(signal.aborted, false);
        if (manual) {
            state.active = A;
            await emit('persona', A);
            assert.equal(signal.aborted, true);
        }
        result.resolve(Response.json([A, B, C]));
        await switching;
        assert.equal(state.active, manual ? A : C);
        assert.deepEqual(state.selections.map(x => x.value), manual ? [] : [C]);
        assert.deepEqual(host.chatMetadata, { persona: C });
        assert.equal(state.requests.length, 1);
    });
}

test('a late chat response cannot revive a handoff after leaving the conversation', async t => {
    const { state, go, finish, ready } = await overlappingChats(t);
    await go(null, null, '');
    await finish();
    await go(0, C, '新章');
    assert.deepEqual(ready, ['新章', '新章']);
    assert.equal(state.active, B);
    assert.deepEqual(state.requests, []);
});

test('a changed target with old metadata cannot become the source of the next handoff', async t => {
    const { state, host, go, emit } = setup(t, () => {});
    host.characterId = 1;
    await emit('chat', state.name);
    await go(0, B);
    assert.equal(state.active, A);
    assert.deepEqual(state.requests, []);
    await go(1, C);
    assert.equal(state.active, C);
    assert.equal(state.requests.length, 1);
});

test('a delayed completion leaves a manual selection intact on a same-chat reload', async t => {
    const { state, go, emit, finish } = await overlappingChats(t);
    state.active = A;
    await emit('persona', A);
    await finish();
    await go(1, B, '新章');
    assert.equal(state.active, A);
    assert.deepEqual(state.requests, []);
    await go(0, C, '新章');
    assert.equal(state.active, C);
    assert.equal(state.requests.length, 1);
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

test('startup with a restored row does not trust stale injection fields or change a temporary name', async t => {
    const { host, stop, state } = setup(t);
    stop();
    const p = host.powerUserSettings;
    host.name1 = '临时姓名';
    p.persona_descriptions[A] = { description:'正文', position:1, depth:0, role:2, lorebook:'书' };
    Object.assign(p, { persona_description:'正文', persona_description_position:0, persona_description_depth:0,
        persona_description_role:2, persona_description_lorebook:'书' });
    for (const changes of [{}, {persona_description:'旧正文'}, {persona_description_position:3},
        {persona_description_depth:4}, {persona_description_role:1}, {persona_description_lorebook:'旧书'}]) {
        const expected = structuredClone(p);
        Object.assign(p,changes);
        const before = structuredClone(p);
        const detach = watchConnections();
        await tick();
        assert.equal(await current(), Object.keys(changes).length ? '' : A);
        assert.deepEqual(p,before);
        assert.equal(host.name1,'临时姓名');
        assert.equal(state.saves,0);
        detach();
        unconfirmedSelection.delete(p);
        Object.assign(p,expected);
    }
});

test('implicit host defaults still allow a locked same-name chat to select its own persona', async t => {
    const { host, state, go } = setup(t);
    const prefs = host.powerUserSettings;
    prefs.persona_description = '甲';
    Object.assign(prefs.persona_descriptions[A], { position: 0, role: 0, depth: 2, lorebook: '' });
    await tick();
    assert.equal(await current(), A);
    await go(1, C);
    assert.equal(await current(), C);
    assert.deepEqual(state.selections.map(step => step.value), [C]);
    assert.equal(state.saves, 0);
});

test('missing host fields do not match non-default values, including zero depth', async t => {
    const { host, state } = setup(t);
    const prefs = host.powerUserSettings;
    prefs.persona_description = '甲';
    prefs.persona_descriptions[A].depth = 0;
    await tick();
    assert.equal(await current(), '');
    assert.equal(state.saves, 0);
});

test('a late deletion notice leaves an already reselected owner active', async t => {
    const { host, emit } = setup(t);
    const p = host.powerUserSettings;
    await tick();
    p.persona_descriptions[A] = { description:'恢复的身份' };
    await emit('persona', A);
    assert.equal(await current(), A);
    await emit('delete', { avatarId: A });
    assert.equal(await current(), A);
});

test('same-ID replacement blocks sync before the old native deletion notification arrives', async t => {
    const { host, emit } = setup(t);
    const settings = host.powerUserSettings;
    const { matchesSelection } = await import('../dist/connections.js');
    await tick();
    assert.equal(await current(), A);
    settings.persona_descriptions[A].description = '原地更新';
    assert.equal(await current(), A);
    settings.persona_descriptions[A] = { ...settings.persona_descriptions[A] };
    assert.equal(matchesSelection(A, settings), false);
    assert.equal(await current(), '');
    await assert.rejects(toggleLock(A, 'chat'), /missing/);
    await emit('delete', { avatarId: A });
    assert.equal(await current(), '');
    await emit('persona', A);
    assert.equal(await current(), A);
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

for (const side of ['source', 'copy', 'both', 'replacement']) {
    test('editing native fields during a copy preserves inheritance only for the observed pair: ' + side, async t => {
        const { host, register, rows, prefs } = copying(t);
        host.SlashCommandParser.commands['persona-update'] = { callback: args => {
            rows[args.persona].description = args.description;
            return args.persona;
        } };
        const finish = register(B);
        for (const id of side === 'source' ? [A] : side === 'copy' ? [B] : [B, A]) {
            const before = getItem(id);
            await storePerson(id, { ...before.user, body: 'edit ' + id }, '', null, before);
        }
        if (side === 'replacement') rows[B] = { ...rows[B], description: 'not the copy' };
        await finish();
        assert.equal(rows[B].description, side === 'replacement' ? 'not the copy' : side === 'source' ? '甲' : 'edit ' + B);
        assert.deepEqual(prefs().cardInfo[B], side === 'replacement' ? undefined : privateInfo);
        assert.deepEqual(artwork(B), side === 'replacement' ? undefined : picture);
    });
}

test('already queued copy and delete listeners stop when the extension is disabled', async t => {
    const { host, state } = setup(t);
    host.eventTypes.PERSONA_CREATED = 'added';
    const queued = {};
    const on = host.eventSource.on;
    host.eventSource.on = (key, callback) => { on(key, callback); queued[key] = callback; };
    host.extensionSettings = { personaManager: {} };
    const stop = watchArtwork();
    remember({ cardInfo: { [A]: privateInfo } }, A);
    const before = state.saves;
    const pending = queued.added({ avatarId: B, duplicatedFromAvatarId: A });
    stop();
    await pending;
    await queued.delete({ avatarId: A });
    assert.equal(state.saves, before);
    assert.deepEqual(host.extensionSettings.personaManager.cardInfo, { [A]: privateInfo });
});

for (const operation of ['set', 'update', 'duplicate', 'delete']) {
    test('a last-moment identity change cannot redirect persona-' + operation, async t => {
        const { host, state, emit } = setup(t);
        await Promise.resolve();
        host.powerUserSettings.personas[C] = B;
        const target = getItem(B);
        const issued = [];
        host.SlashCommandParser.commands['persona-' + operation] = { callback: () => { issued.push(operation); return B; } };
        state.get = id => {
            if (!id) return state.active;
            queueMicrotask(() => { state.active = C; void emit('persona', C); });
            return id;
        };
        const run = {
            set: () => activate(B),
            update: () => storePerson(B, { ...target.user, body: 'changed' }, '', null, target),
            duplicate: () => duplicate(B),
            delete: () => remove(B),
        };
        await assert.rejects(run[operation](), /avatarCollision/);
        assert.deepEqual(issued, []);
        assert.ok(Object.hasOwn(host.powerUserSettings.personas, C));
    });
}

test('a finished large restore cannot block ordinary name-only entries created afterwards', async t => {
    const { host, emit } = setup(t);
    const input = restoreInput(t), settings = host.powerUserSettings;
    host.extensionSettings = { personaManager: {} };
    const source = { size: 6 * 1024 * 1024 + 1, text: assert.fail };
    input.files = [source];
    await checkRestore(host, source);
    settings.personas['large.png'] = 'Large';
    assert.throws(() => guardRestore(host, 'large.png'), /restorePending/);
    settings.persona_descriptions['large.png'] = { description: 'full' };
    input.files = [];
    await emit(host.eventTypes.SETTINGS_UPDATED);
    settings.personas['later.png'] = 'Later';
    guardRestore(host, 'later.png');
    guardRestore(host, A, 'delete');
});
