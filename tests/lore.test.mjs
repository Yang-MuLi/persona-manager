import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBook, orientBook, prepareNativeEntries, uniqueBook } from '../dist/lore.js';
import { lore, native } from './demo.mjs';

const clone = value => JSON.parse(JSON.stringify(value));

test('mixed-format entries preserve standard keys, id and either explicit off switch', () => {
    const a = { id: 8, keys: ['甲'], key: [], content: '正文', enabled: false, constant: true };
    for (const entries of [[a], { 8: a }]) {
        const book = normalizeBook({ entries }, 'Book');
        const [item] = book.entries;
        assert.equal(item.id, 8);
        assert.equal(item.constant, true);
        assert.equal(item.enabled, false);
        assert.deepEqual(item.keys, ['甲']);
        assert.deepEqual(normalizeBook(clone(book), 'Book'), book);
    }
    for (const entry of [
        { ...a, enabled: true, disable: true },
        { ...a, disable: false },
        { uid: 8, key: [], enabled: false, disable: false, content: 'Note' },
        { uid: 9, key: [], enabled: 'false', content: 'Note' },
        { ...a, enabled: 0 },
    ]) assert.equal(normalizeBook({ entries: [entry] }, 'Book').entries[0].enabled, false);
    assert.throws(() => normalizeBook({ entries: [{ ...a, enabled: '?' }] }, 'Book'), /badBook/);
});

test('a single keyword string survives intact and malformed keyword objects are reported', () => {
    const book = normalizeBook({ entries: [{ keys: '甲,乙', secondary_keys: '纸鸢', content: '' }] }, 'Book');
    assert.deepEqual(book.entries[0].keys, ['甲,乙']);
    assert.deepEqual(book.entries[0].secondary_keys, ['纸鸢']);
    for (const keys of [{ term: 'a' }, 45, [true, {}]]) {
        assert.throws(() => normalizeBook({ entries: [{ keys, content: '' }] }, 'Book'), /badBook/);
    }
});

test('native rows with empty portable aliases retain their active keywords and placement', () => {
    const row = { uid: 7, key: ['ST'], keys: [], keysecondary: ['ST2'], secondary_keys: [], content: '正文',
        disable: true, enabled: true, position: 4, depth: 3, order: 79, role: 2 };
    for (const entries of [{ 7: row }, [row]]) {
        const [e] = normalizeBook({ entries }, 'B').entries;
        assert.equal(e.enabled, false);
        assert.equal(e.id, 7);
        assert.deepEqual(e.keys, ['ST']);
        assert.deepEqual(e.secondary_keys, ['ST2']);
        assert.equal(e.extensions.position, 4);
        assert.equal(e.extensions.depth, 3);
        assert.equal(e.extensions.role, 2);
        assert.equal(e.insertion_order, 79);
    }
});

test('a UID-tracked original keeps only portable metadata across native edits', () => {
    const source = normalizeBook({
        description: 'Book overview',
        entries: [{ id: 7, name: 'Archive', comment: 'Index', content: 'OLD_TEXT', keys: ['OLD_KEY'],
            enabled: true, priority: 0, extensions: { group_weight: 0, private: 'OLD_PLUGIN' } }],
    }, 'Book');
    assert.equal(source.description, 'Book overview');
    assert.equal(source.entries[0].name, 'Archive');
    assert.equal(source.entries[0].comment, 'Index');
    assert.equal(source.entries[0].extensions.group_weight, 0);
    const originalData = { ...source, entries: source.entries.map(e => ({ ...e, uid: e.id })) };
    const current = normalizeBook({ originalData, entries: {
        7: { uid: 7, key: ['New key'], content: 'New text', comment: 'New note', disable: true, groupWeight: 0 },
        8: { uid: 8, key: [], content: 'Other' },
    } }, 'Current');
    const swapped = orientBook(current, text => text.toUpperCase());
    assert.equal(swapped.description, 'Book overview');
    assert.equal(swapped.entries[0].comment, 'New note');
    assert.equal(swapped.entries[0].name, 'Archive');
    assert.equal(swapped.entries[0].priority, 0);
    assert.equal(swapped.entries[0].enabled, false);
    assert.equal(swapped.entries[0].content, 'NEW TEXT');
    assert.equal(swapped.entries[0].extensions.group_weight, 0);
    assert.equal(swapped.entries[1].name, undefined);
    assert.doesNotMatch(JSON.stringify(swapped), /OLD_/);
});

test('legacy ID-only originals cannot lend deleted names or priorities to replacement entries', () => {
    const originalData = normalizeBook({ entries: [
        { id: 0, name: '旧条目名·惊喜生日会', priority: 88, keys: ['蛋糕'], secondary_keys: ['芒果'],
            comment: '旧笔记', content: '准备一份芒果蛋糕。' },
        { id: 1, name: '面包', priority: 0, keys: ['烤箱'], comment: '保留对照', content: '烤面包前先预热。' },
    ] }, '厨房');
    const entries = {
        0: { uid: 0, key: ['蛋糕'], keysecondary: ['芒果'], comment: '旧笔记', content: '准备一份芒果蛋糕。' },
        1: { uid: 1, key: ['烤箱'], comment: '保留对照', content: '烤面包前先预热。' },
    };
    const raw = { originalData, entries };
    const before = clone(raw);
    const [original, control] = normalizeBook(raw, '厨房').entries;
    assert.equal(original.name, '旧条目名·惊喜生日会');
    assert.equal(original.priority, 88);
    assert.equal(control.name, '面包');
    assert.equal(control.priority, 0);
    assert.deepEqual(normalizeBook({ originalData, entries: { 1: entries[1] } }, '厨房').entries, [control]);
    for (const changes of [
        { content: '小米熬粥。', comment: '煮粥', key: [], keysecondary: [] },
        { content: '小米熬粥。' }, { comment: '新笔记' }, { key: ['小米'] }, { keysecondary: [] },
    ]) {
        const current = { ...entries[0], ...changes };
        const result = normalizeBook({ originalData, entries: { ...entries, 0: current } }, '厨房');
        const [fresh, kept] = result.entries;
        assert.equal(Object.hasOwn(fresh, 'name'), false);
        assert.equal(Object.hasOwn(fresh, 'priority'), false);
        assert.equal(fresh.content, current.content);
        assert.equal(fresh.comment, current.comment);
        assert.deepEqual(kept, control);
        assert.doesNotMatch(JSON.stringify(result), /惊喜生日会/);
    }
    assert.deepEqual(raw, before);
});

test('ambiguous, mismatched and explicitly cleared original metadata cannot reappear', () => {
    const old = { id: 4, name: 'removed', priority: 7, keys: ['one'], content: 'text' };
    const live = { uid: 4, key: ['one'], content: 'text' };
    for (const originals of [[{ ...old, uid: 8 }], [old, old], [{ ...old, keys: {} }]]) {
        const [item] = normalizeBook({ entries: { 4: live }, originalData: { entries: originals } }, 'A').entries;
        assert.equal(item.name, undefined);
        assert.equal(item.priority, undefined);
    }
    for (const fields of [{ name: '', priority: null }, { name: 'current', priority: 0 }]) {
        const [item] = normalizeBook({ entries: { 4: { ...live, ...fields } }, originalData: { entries: [old] } }, 'A').entries;
        assert.equal(item.name, fields.name || undefined);
        assert.equal(item.priority, fields.priority ?? undefined);
    }
});

test('a fresh native blank entry cannot inherit a deleted blank entry with identical text and keys', () => {
    const old = { id: 0, name: 'private', priority: 42, keys: [], secondary_keys: [], content: '', comment: '', extensions: {} };
    const fresh = { uid: 0, key: [], keysecondary: [], content: '', comment: '', addMemo: false };
    for (const previous of [old, { ...old, uid: 0 }]) {
        const originalData = { entries: [previous] };
        const load = current => normalizeBook({ originalData, entries: { 0: current } }, 'A').entries[0];
        const kept = load({ ...fresh, extensions: {} });
        assert.equal(kept.name, 'private');
        assert.equal(kept.priority, 42);
        for (const current of [fresh, { ...fresh, addMemo: true, comment: '煮粥', content: '小米熬粥。' }]) {
            const replacement = load(current);
            assert.equal(replacement.name, undefined);
            assert.equal(replacement.priority, undefined);
        }
    }
});

test('a native duplicate that reuses an old ID cannot revive metadata from a matching template', () => {
    for (const text of ['', 'Same text']) {
        const template = { content: text, comment: '', keys: text ? ['a'] : [], secondary_keys: [] };
        const originals = [
            { ...template, id: 0, name: 'Deleted', priority: 712, use_regex: false, enabled: false, extensions: { position: 4 } },
            { ...template, id: 1, name: 'Public', priority: 30, use_regex: true, enabled: true, extensions: { position: 0 } },
        ];
        const live = { uid: 1, key: template.keys, keysecondary: [], content: text, comment: '', addMemo: false,
            displayIndex: 1, disable: false, position: 0, extensions: { position: 0 } };
        const input = { originalData: { entries: originals }, entries: { 0: { ...live, uid: 0 }, 1: live } };
        const [copy, source] = normalizeBook(input, 'Book').entries;
        assert.equal(copy.name, undefined);
        assert.equal(copy.priority, undefined);
        assert.equal(copy.use_regex, true);
        assert.equal(source.name, 'Public');
        assert.equal(source.priority, 30);
    }
});

test('a moved entry with a reused legacy ID cannot export deleted metadata on conflicting settings', () => {
    const old = { id: 0, name: 'Deleted', priority: 721, use_regex: false, keys: ['FOCUS'], content: '灯塔',
        enabled: false, constant: false, selective: true, insertion_order: 15, extensions: { position: 0, scan_depth: 1 } };
    const live = { uid: 0, key: old.keys, content: old.content, addMemo: false, disable: true, constant: false,
        selective: true, order: 15, extensions: { ...old.extensions }, displayIndex: 0 };
    const read = (changes, source = old) => normalizeBook({
        originalData: { entries: [source] }, entries: { 0: { ...live, ...changes } },
    }, 'A').entries[0];
    const keep = e => assert.deepEqual([e.name, e.priority, e.use_regex], ['Deleted', 721, false]);
    keep(read({ displayIndex: 3 }));
    keep(read({ order: 240, disable: false, constant: true }, { ...old, uid: 0 }));
    keep(read({ extensions: { ...live.extensions, plugin_data: { other: 1 } } }));
    const current = read({ order: 240, name: 'Current', priority: 0, use_regex: false });
    assert.deepEqual([current.name, current.priority, current.use_regex], ['Current', 0, false]);
    for (const changes of [
        { disable: false, constant: true, order: 240 }, { disable: false }, { constant: true }, { order: 240 },
        { selective: false }, { extensions: {} }, { extensions: { position: 0 } },
    ]) {
        const e = read(changes);
        assert.deepEqual([e.name, e.priority, e.use_regex], [undefined, undefined, true]);
        assert.equal(e.content, live.content);
        assert.deepEqual(e.keys, live.key);
        assert.equal(e.insertion_order, changes.order ?? 15);
        assert.equal(e.enabled, !(changes.disable ?? true));
        assert.equal(e.constant, changes.constant ?? false);
    }
});

test('legacy entries must still agree with the active position and options, even if their extension copies match', () => {
    const old = { id: 0, keys: ['/sea/'], content: '海图', comment: '港口', enabled: true, insertion_order: 100,
        name: 'Deleted', priority: 777, use_regex: false, position: 'before_char', extensions: {} };
    const live = { uid: 0, key: old.keys, content: old.content, comment: old.comment, disable: false, order: 100,
        addMemo: true, extensions: {}, position: 0, role: 0, depth: 4, probability: 100, useProbability: true,
        scanDepth: null, caseSensitive: null, matchWholeWords: null, useGroupScoring: null, group: '', groupWeight: 100 };
    const load = (fields, previous = old) => normalizeBook({
        originalData: { entries: [previous] }, entries: { 0: { ...live, extensions: previous.extensions, ...fields } },
    }, 'A').entries[0];
    const metadata = e => [e.name, e.priority, e.use_regex];
    const keep = ['Deleted', 777, false], skip = [undefined, undefined, true];
    assert.deepEqual(metadata(load({})), keep);
    assert.deepEqual(metadata(load({ displayIndex: 5, role: null, sticky: 0, cooldown: 0, delay: 0, delayUntilRecursion: 0 })), keep);
    for (const change of [
        { position: 1 }, { scanDepth: 0 }, { group: 'new' }, { caseSensitive: true }, { matchWholeWords: false },
        { useGroupScoring: true }, { selectiveLogic: 3 }, { probability: 0 }, { useProbability: false }, { depth: 6 },
        { groupWeight: 0 }, { groupOverride: true }, { ignoreBudget: true }, { matchPersonaDescription: true },
        { sticky: '0' }, { delayUntilRecursion: 1 }, { excludeRecursion: true }, { vectorized: true },
    ]) {
        const item = load(change);
        assert.deepEqual(metadata(item), skip, JSON.stringify(change));
        assert.deepEqual(item.keys, old.keys);
        assert.equal(item.content, old.content);
        assert.equal(item.position, change.position === 1 ? 'after_char' : 'before_char');
        assert.deepEqual(metadata(load(change, { ...old, uid: 0 })), keep);
    }
    const explicit = { ...old, extensions: { position: 4, role: 2, scan_depth: 5, match_whole_words: false } };
    const same = { position: 4, role: 2, scanDepth: 5, matchWholeWords: false };
    assert.deepEqual(metadata(load(same, explicit)), keep);
    for (const change of [{ position: 0 }, { role: 0 }, { role: null }, { scanDepth: null }, { matchWholeWords: null }]) {
        assert.deepEqual(metadata(load({ ...same, ...change }, explicit)), skip);
    }
    const noPosition = { ...old };
    delete noPosition.position;
    assert.deepEqual(metadata(load({ position: 1 }, noPosition)), keep);
    assert.deepEqual(metadata(load({ position: 0 }, noPosition)), skip);
    assert.deepEqual(metadata(load({ position: 1, name: 'Current', priority: 0, use_regex: false })), ['Current', 0, false]);
});

test('local trigger, automation and character filters can rule out old owners without being shared', () => {
    const old = { id: 0, keys: ['/same/'], content: 'same', name: 'Old only', priority: 777, use_regex: false,
        extensions: { triggers: ['swipe', 'normal'], automation_id: 'old local' } };
    const live = { uid: 0, key: old.keys, content: old.content, extensions: clone(old.extensions), addMemo: false,
        triggers: ['normal', 'swipe'], automationId: 'old local', characterFilter: [] };
    const read = (fields, previous = old) => {
        const item = normalizeBook({ entries: { 0: { ...live, ...fields } }, originalData: { entries: [previous] } }, 'A').entries[0];
        assert.doesNotMatch(JSON.stringify(item), /automation|triggers|characterFilter|old local|new local|swipe|private-id/);
        return [item.name, item.priority, item.use_regex];
    };
    const keep = ['Old only', 777, false], skip = [undefined, undefined, true];
    assert.deepEqual(read({}), keep);
    assert.deepEqual(read({ characterFilter: { names: [], tags: [] }, triggers: ['normal', 'normal', 'swipe'] }), keep);
    assert.deepEqual(read({ extensions: {}, triggers: [], automationId: '' }, { ...old, extensions: {} }), keep);
    for (const changes of [
        { triggers: ['swipe'] }, { automationId: 'new local' },
        { extensions: { ...old.extensions, triggers: ['continue'] } },
        { extensions: { ...old.extensions, automation_id: 'new local' } },
        { characterFilter: [{ type: 'persona', name: 'private-id', state: 'oneOf' }] },
        { characterFilter: { names: ['private-id'], tags: [] } },
        { characterFilter: { names: [], tags: ['private-id'] } },
    ]) {
        assert.deepEqual(read(changes), skip);
        assert.deepEqual(read(changes, { ...old, uid: 0 }), keep);
    }
});

test('legacy metadata follows native defaults for omitted flags, order and editor initialization', () => {
    const old = { id: 0, keys: [], content: 'same', name: 'Old only', priority: 777, use_regex: false, extensions: {} };
    const live = { uid: 0, key: [], content: old.content, addMemo: false, disable: true, constant: false, selective: false,
        useProbability: true, position: 1, role: 0, sticky: null, cooldown: null, delay: null };
    const read = (fields, previous = old) => {
        const item = normalizeBook({ entries: { 0: { ...live, extensions: previous.extensions, ...fields } },
            originalData: { entries: [previous] } }, 'A').entries[0];
        return [item.name, item.priority, item.use_regex];
    };
    const keep = ['Old only', 777, false], skip = [undefined, undefined, true];
    for (const changes of [{ constant: true }, { selective: true }, { disable: false }, { order: 325 }]) {
        assert.deepEqual(read(changes), skip);
    }
    for (const fields of [{}, { order: 0 }, { order: 100 }]) assert.deepEqual(read(fields), keep);
    assert.deepEqual(read({ order: 325 }, { ...old, insertion_order: '325' }), keep);
    const editor = { selective: true, addMemo: true, role: null, sticky: 0, cooldown: 0, delay: 0 };
    assert.deepEqual(read(editor), keep);
    assert.deepEqual(read(editor, { ...old, selective: false, extensions: { useProbability: false } }), keep);
    assert.deepEqual(read({ ...editor, position: 4, role: 0 }, { ...old, extensions: { position: 4 } }), keep);
    assert.deepEqual(read({ ...editor, constant: true }), skip);
    assert.deepEqual(read({ ...editor, order: 325 }), skip);
    assert.deepEqual(read({ ...editor, triggers: ['normal'] }), skip);
});

test('an ordinary reorder keeps legacy names while a copied display index can disambiguate identical rows', () => {
    const originals = ['First', 'Second'].map((name, id) => ({ id, name, keys: [], content: '', extensions: {} }));
    const display = (first, second) => {
        const rows = [first, second].map((displayIndex, uid) => ({ uid, displayIndex, key: [], content: '', extensions: {} }));
        return normalizeBook({ originalData: { entries: originals }, entries: { ...rows } }, 'A').entries.map(e => e.name);
    };
    assert.deepEqual(display(1, 0), ['First', 'Second']);
    assert.deepEqual(display(1, 1), [undefined, 'Second']);
    originals[1].extensions.display_index = 12;
    assert.deepEqual(display(12, 12), [undefined, 'Second']);
});

test('sorting a legacy book before duplicating to a new ID keeps the original metadata', () => {
    const originals = ['First', 'Second'].map((name, id) => ({
        id, name, keys: [name], content: name, priority: 404 + id, use_regex: false, extensions: {},
    }));
    const live = (uid, name, displayIndex) => ({ uid, displayIndex, content: name, key: [name], extensions: {} });
    const entries = { 0: live(0, 'First', 2), 1: live(1, 'Second', 1), 2: live(2, 'First', 2) };
    const [first, second, copy] = normalizeBook({ originalData: { entries: originals }, entries }, 'A').entries;
    assert.deepEqual([first.name, first.priority, first.use_regex], ['First', 404, false]);
    assert.equal(second.name, 'Second');
    assert.equal(copy.name, undefined);
    assert.equal(copy.priority, undefined);
});

test('literal V3 keys retain their flag only for an unambiguous entry with both key lists unchanged', () => {
    const old = { id: 4, uid: 4, keys: ['/garden/'], secondary_keys: ['/tea/'], content: 'old', use_regex: false };
    const live = { uid: 4, key: ['/garden/'], keysecondary: ['/tea/'], content: 'edited', extensions: {}, addMemo: true };
    const read = (changes, originals = [old]) => normalizeBook({
        entries: { 4: { ...live, ...changes } }, originalData: { entries: originals },
    }, 'A').entries[0];
    assert.equal(read({}).use_regex, false);
    assert.equal(read({ use_regex: true }).use_regex, true);
    assert.equal(read({ key: ['new'], use_regex: false }).use_regex, false);
    for (const changes of [{ key: ['new'] }, { keysecondary: [] }, { keysecondary: ['other'] }]) {
        assert.equal(read(changes).use_regex, true);
    }
    for (const originals of [[], [old, old], [{ ...old, uid: 5 }], [{ ...old, use_regex: 'false' }]]) {
        assert.equal(read({}, originals).use_regex, true);
    }
    const legacy = { ...old };
    delete legacy.uid;
    assert.equal(read({ content: old.content }, [legacy]).use_regex, false);
    assert.equal(read({}, [legacy]).use_regex, true);
    const fresh = { ...live };
    delete fresh.extensions;
    assert.equal(normalizeBook({ entries: { 4: fresh }, originalData: { entries: [old] } }, 'A').entries[0].use_regex, true);
});

test('native edits update both keyword copies without carrying a stale literal flag into exports', () => {
    const book = normalizeBook({ entries: [
        { id: 9, content: '', name: 'Keep', keys: ['/old/'], secondary_keys: ['tea'], use_regex: false },
        { id: 2, content: '', keys: ['a'], use_regex: true },
    ] }, 'Book');
    const old = { ...book.entries[0], uid: 9 };
    const row = { uid: 9, content: '', key: old.keys, keysecondary: old.secondary_keys, extensions: {} };
    const entries = { 9: row, 2: { uid: 2, content: '', key: ['a'] } };
    prepareNativeEntries(entries, book.entries);
    assert.deepEqual(entries[2], { uid: 2, content: '', key: ['a'], characterFilter: [] });
    const original = clone({ entries, originalData: { entries: [old] } });
    const read = input => normalizeBook(input, 'Book').entries.find(e => e.id === 9);
    assert.equal(read(original).use_regex, false);
    assert.doesNotMatch(JSON.stringify(original.originalData), /pmx/);
    for (const [local, mirror] of [['key', 'keys'], ['keysecondary', 'secondary_keys']]) {
        const edited = clone(original);
        edited.entries[9][local] = edited.originalData.entries[0][mirror] = ['/new-[0-9]+/'];
        const result = read(edited);
        assert.equal(result.use_regex, true);
        assert.equal(result.name, 'Keep');
        assert.doesNotMatch(JSON.stringify(result), /pmx/);
    }
});

test('a cleared memo stays empty on reimport while an absent memo can use the entry name', () => {
    const row = { name: '春季分区', keys: [], content: '' };
    const book = normalizeBook({ entries: [row, { ...row, comment: '' }, { ...row, comment: '  ' }] }, 'A');
    assert.deepEqual(book.entries.map(e => e.comment), ['春季分区', '', '  ']);
    assert.deepEqual(normalizeBook(clone(book), 'A'), book);
});

test('portable placement defaults to after and uses explicit numeric positions before the text alias', () => {
    const rows = [
        {}, { position: 'before_char' }, { position: 'after_char' },
        { position: 'after_char', extensions: { position: 0 } },
        { position: 'before_char', extensions: { position: 1 } },
        { position: 'before_char', extensions: { position: 4 } },
        { uid: 9, key: [] },
    ];
    const book = normalizeBook({ entries: rows.map(data => ({ content: '', ...data })) }, 'A');
    assert.deepEqual(book.entries.map(e => e.position), [
        'after_char', 'before_char', 'after_char', 'before_char', 'after_char', 'after_char', 'before_char',
    ]);
    assert.deepEqual(book.entries.map(e => e.extensions.position), [undefined, undefined, undefined, 0, 1, 4, undefined]);
    assert.deepEqual(normalizeBook(clone(book), 'A'), book);
});

test('nullable command options survive native JSON and character book import with the same scan behavior', () => {
    const local = { role: '2', scanDepth: '1', sticky: '4', cooldown: '3', delay: '0',
        caseSensitive: 'true', matchWholeWords: 'true', useGroupScoring: 'true' };
    const portable = { role: '2', scan_depth: '1', sticky: '4', cooldown: '3', delay: '0',
        case_sensitive: 'true', match_whole_words: 'true', use_group_scoring: 'true' };
    const expected = { role: 2, scan_depth: 1, sticky: 4, cooldown: 3, delay: 0,
        case_sensitive: true, match_whole_words: true, use_group_scoring: true };
    for (const entries of [{ 0: { uid: 0, key: [], content: '', ...local } }, [{ keys: [], content: '', extensions: portable }]]) {
        const book = normalizeBook({ entries }, 'A');
        assert.deepEqual(book.entries[0].extensions, expected);
        assert.equal(book.entries[0].case_sensitive, true);
        assert.deepEqual(normalizeBook(clone(book), 'A'), book);
    }
    // 1.20.1 uses JS truthiness in both the actual scanner and the select controls.
    const fields = { role: '1', case_sensitive: 'false', match_whole_words: false, use_group_scoring: '0' };
    const [item] = normalizeBook({ entries: [{ content: '', extensions: fields }] }, 'A').entries;
    assert.deepEqual(item.extensions, { role: 1, case_sensitive: true, match_whole_words: false, use_group_scoring: true });
});

test('command conversion is limited to supported fields and validated primitive values', () => {
    const fields = {
        position: '4', depth: '3', role: '3', sticky: '1e309', cooldown: '0x10', delay: '1..5', scan_depth: '9007199254740992',
        case_sensitive: 'arbitrary', match_whole_words: ['true'], use_group_scoring: {}, group_override: 'true',
        useProbability: -1, delay_until_recursion: -1.5, automation_id: 'private', unknown: 'private',
    };
    const [item] = normalizeBook({ entries: [{ content: '', extensions: fields }] }, 'A').entries;
    assert.deepEqual(item.extensions, {});
    assert.equal(item.case_sensitive, undefined);
});

test('nullable command fields accept on/off and decimal spellings of whole numbers', () => {
    const native = { caseSensitive: 'on', matchWholeWords: 'off', useGroupScoring: 'ON', scanDepth: '1.0', delay: '+2.00', sticky: '+1' };
    const fields = { case_sensitive: 'on', match_whole_words: 'off', use_group_scoring: 'ON', scan_depth: '1.0', delay: '+2.00', sticky: '+1' };
    const expected = { case_sensitive: true, match_whole_words: true, use_group_scoring: true, scan_depth: 1, delay: 2, sticky: 1 };
    for (const entries of [{ 0: { uid: 0, key: [], content: '', ...native } }, [{ content: '', keys: [], extensions: fields }]]) {
        const book = normalizeBook({ entries }, 'A');
        assert.deepEqual(book.entries[0].extensions, expected);
        assert.deepEqual(normalizeBook(clone(book), 'A'), book);
    }
});

test('nonempty boolean commands preserve native matching without leaking unrecognized text', () => {
    for (const [value, expected] of [['yes', true], ['NO', true], [' null ', true], ['false', true], [false, false],
        [true, true], [null], ['arbitrary'], ['{{user}}'], [{}], [['yes']]]) {
        const local = { caseSensitive: value, matchWholeWords: value, useGroupScoring: value };
        const portable = { case_sensitive: value, match_whole_words: value, use_group_scoring: value };
        for (const entries of [{ 0: { uid: 0, content: '', ...local } }, [{ content: '', extensions: portable }]]) {
            const book = normalizeBook({ entries }, 'A');
            const flags = expected === undefined ? {} : {
                case_sensitive: expected, match_whole_words: expected, use_group_scoring: expected,
            };
            assert.deepEqual(book.entries[0].extensions, flags);
            assert.equal(book.entries[0].case_sensitive, expected);
            assert.deepEqual(normalizeBook(JSON.parse(JSON.stringify(book)), 'A'), book);
        }
    }
});

test('only entry scan depth follows native numeric command coercion, including a zero-length scan', () => {
    for (const [value, expected] of [['-1', 0], ['00000000000000001', 1], ['0x1', 1],
        [' 0X10 ', 16], ['0o17', 15], ['0b11', 3], ['-.5', 0], ['-1e1', 0], [''], [' '], ['0b2'], ['0x'],
        ['1_000'], ['-0x1'], ['-Infinity'], ['-9007199254740992'], ['1e309'], ['1ms'], [false], [[1]]]) {
        const timers = { sticky: value, cooldown: value, delay: value };
        const native = { 0: { uid: 0, content: '', scanDepth: value, ...timers } };
        const card = [{ content: '', extensions: { scan_depth: value, ...timers } }];
        for (const entries of [native, card]) {
            const book = normalizeBook({ entries, scan_depth: value }, 'A');
            assert.deepEqual(book.entries[0].extensions, expected === undefined ? {} : { scan_depth: expected });
            assert.equal(book.scan_depth, undefined);
            assert.deepEqual(normalizeBook(JSON.parse(JSON.stringify(book)), 'A'), book);
        }
    }
});

test('fractional timing survives numeric inputs and decimal command text without relaxing other fields', () => {
    for (const [value, expected] of [[0, 0], [0.5, 0.5], [1.5, 1.5], [2, 2], ['1.5', 1.5], [' +2.50 ', 2.5],
        ['.5', 0.5], ['2.', 2], ['1e3', 1000], [-1], [Infinity], [NaN], [true], ['.'], [''], ['-0.5'], ['0x10'],
        ['1.5s'], ['9007199254740992'], [9007199254740992], ['1,5'], [{}], [[1.5]]]) {
        const fields = { sticky: value, cooldown: value, delay: value, role: '1.5', delay_until_recursion: '1.5' };
        const wanted = expected == null ? {} : { sticky: expected, cooldown: expected, delay: expected };
        for (const entries of [{ 1: { uid: 1, content: '', key: [], ...fields } }, [{ content: '', extensions: fields }]]) {
            const book = normalizeBook({ entries }, 'A');
            assert.deepEqual(book.entries[0].extensions, wanted);
            assert.deepEqual(normalizeBook(clone(book), 'A'), book);
        }
    }
});

test('only entry scan depth and timers accept in-range decimal exponents from commands', () => {
    for (const [value, expected] of [['1e1', 10], [' +3.E+0 ', 3], ['.25e2', 25], ['25e-1', 2.5],
        ['9007199254740991e0', Number.MAX_SAFE_INTEGER], ['9007199254740992e0'], ['1e309'],
        ['.e2'], ['1e'], ['2e+'], ['1e--2'], ['1e2e3'], ['1e 2'], ['1e2ms']]) {
        const fields = { sticky: value, cooldown: value, delay: value, role: '1e0', depth: '2e0', delayUntilRecursion: '1e0' };
        const native = { 0: { uid: 0, content: '', key: [], scanDepth: value, ...fields } };
        const card = [{ content: '', extensions: { scan_depth: value, ...fields, delay_until_recursion: '1e0' } }];
        const wanted = expected === undefined ? {} : { scan_depth: expected, sticky: expected, cooldown: expected, delay: expected };
        for (const entries of [native, card]) {
            const book = normalizeBook({ entries, scan_depth: value }, 'A');
            assert.deepEqual(book.entries[0].extensions, wanted, value);
            assert.equal(book.scan_depth, undefined);
            assert.deepEqual(normalizeBook(clone(book), 'A'), book);
        }
    }
});

test('only sticky and cooldown retain the truthiness of a validated decimal zero from a command', () => {
    for (const input of ['0', '0.0', '+0', '.0', '  +000.00  ', '0e2', '+.0E-3', 0]) {
        const value = typeof input === 'string' ? '0' : 0;
        for (const timer of ['sticky', 'cooldown']) {
            const fields = { sticky: '1', cooldown: '1', delay: input, [timer]: input };
            for (const entries of [{ 1: { uid: 1, content: '', key: [], ...fields } }, [{ content: '', extensions: fields }]]) {
                const book = normalizeBook({ entries }, 'A');
                assert.deepEqual(book.entries[0].extensions, { sticky: 1, cooldown: 1, delay: 0, [timer]: value });
                assert.deepEqual(normalizeBook(clone(book), 'A'), book);
            }
        }
    }
});

test('negative zero from a command registers sticky and cooldown, unlike numeric zero', () => {
    for (const value of ['-0', ' -000.00 ', '-.0', '-0.', '-0e2', '-.00E-3', -0, 0]) {
        const timers = { sticky: value, cooldown: value, delay: '-0' };
        const expected = typeof value === 'string' ? '0' : 0;
        const local = { 0: { uid: 0, key: ['Blue'], content: '', ...timers, scanDepth: value } };
        const card = [{ ...lore.entries[1], extensions: { ...timers, scan_depth: value } }];
        for (const entries of [local, card]) {
            const book = normalizeBook({ entries, scan_depth: '-0' }, 'A');
            assert.equal(book.scan_depth, undefined);
            assert.deepEqual(book.entries[0].extensions, { sticky: expected, cooldown: expected, scan_depth: 0 });
            assert.deepEqual(normalizeBook(clone(book), 'A'), book);
        }
    }
    for (const value of ['-1', '-.01', '-1e-9999', '--0', '-0x0', '-0 e1', '-0s', '-0e', '-00000000000000000']) {
        const fields = { sticky: value, cooldown: value, delay: value };
        const entries = [{ ...lore.entries[1], extensions: fields }];
        assert.deepEqual(normalizeBook({ entries }, 'A').entries[0].extensions, {});
    }
});

test('entry scan depth accepts decimal commands and injection depth stays numeric, without relaxing other options', () => {
    for (const value of [1.5, 0.5, '1.5', ' +.5 ', NaN, Infinity, -1, '-0.5', '1e3', '0x10', 'x', true, {}, [1.5], 2 ** 53]) {
        const valid = [1.5, 0.5, '1.5', ' +.5 ', '1e3'].includes(value);
        const fields = { depth: value, role: '1.5', position: 2.5 };
        const native = { 1: { uid: 1, content: '', key: [], scanDepth: value, ...fields } };
        const card = [{ content: '', extensions: { scan_depth: value, ...fields } }];
        for (const entries of [native, card]) {
            const book = normalizeBook({ entries, scan_depth: 1.5 }, 'A');
            const expected = valid ? { scan_depth: Number(value) } : {};
            if (value === '-0.5' || value === '0x10') expected.scan_depth = Math.max(0, Number(value));
            if (entries === native && value === -1) expected.scan_depth = 0;
            if (valid && typeof value === 'number') expected.depth = value;
            assert.deepEqual(book.entries[0].extensions, expected);
            assert.equal(book.scan_depth, undefined);
            assert.deepEqual(normalizeBook(clone(book), 'A'), book);
        }
    }
});

test('a native negative scan limit stays at zero through repeated card normalization', () => {
    for (const value of [-1, -0.5, -0, '-.5', -Number.MAX_SAFE_INTEGER, 0, 0.25, 12]) {
        const entries = { 3: { uid: 3, key: ['key'], content: 'text', scanDepth: value } };
        const book = normalizeBook({ entries, scan_depth: -1 }, 'A');
        assert.deepEqual(book.entries[0].extensions, { scan_depth: Math.max(0, Number(value)) });
        assert.equal(book.scan_depth, undefined);
        assert.deepEqual(normalizeBook(clone(book), 'A'), book);
        assert.ok(Object.is(entries[3].scanDepth, value));
    }
});

test('SillyTavern character books keep a stopped scan when the server writes a negative number', () => {
    for (const value of [-1, -0.5, -Number.MAX_SAFE_INTEGER]) {
        for (const entry of lore.entries) {
            const source = { ...entry, extensions: { position: entry.extensions.position, scan_depth: value, depth: value } };
            const book = normalizeBook({ entries: [source], scan_depth: value }, 'A');
            assert.deepEqual(book.entries[0].extensions, { position: entry.extensions.position, scan_depth: 0 });
            assert.equal(book.scan_depth, undefined);
            assert.equal(source.extensions.scan_depth, value);
            assert.deepEqual(normalizeBook(clone(book), 'A'), book);
        }
    }
});

test('in-chat injection preserves numeric negative depths on both sides of a card round trip', () => {
    for (const depth of [-Number.MAX_SAFE_INTEGER, -1, -0.5, 0, 1, 4]) {
        for (const role of [0, 1, 2]) {
            const fields = { position: 4, depth, role };
            const native = { 2: { uid: 2, content: 'text', key: [], constant: true, ...fields } };
            const card = [{ content: 'text', constant: true, extensions: fields }];
            for (const entries of [native, card]) {
                const book = normalizeBook({ entries }, 'A');
                assert.deepEqual(book.entries[0].extensions, fields);
                assert.deepEqual(normalizeBook(clone(book), 'A'), book);
            }
        }
    }
});

test('invalid depth values never become a new in-chat position or loosen unrelated options', () => {
    for (const value of [-(2 ** 53), 2 ** 53, Infinity, -Infinity, NaN, false, [], {}, '', ' ']) {
        const fields = { position: 4, depth: value, role: -1, delay: -1 };
        const native = { 1: { uid: 1, content: '', key: [], scanDepth: value, ...fields } };
        const card = [{ content: '', extensions: { scan_depth: value, ...fields } }];
        for (const entries of [native, card]) {
            assert.deepEqual(normalizeBook({ entries }, 'A').entries[0].extensions, { position: 4 });
        }
    }
    for (const position of [undefined, 0, 1, 3, '4', 5, 8]) {
        const entries = [{ content: '', extensions: { position, depth: -1, scan_depth: -1 } }];
        const ext = normalizeBook({ entries }, 'A').entries[0].extensions;
        assert.equal(ext.depth, undefined);
        assert.equal(ext.scan_depth, undefined);
    }
});

test('numeric Risu probability switches preserve zero without overriding a typed boolean', () => {
    for (const [value, enabled] of [[0, false], [35, true], [100, true], [true, true], [false, false]]) {
        const probability = typeof value === 'number' ? value : 0;
        const entries = { 0: { uid: 0, key: [], content: '', probability, useProbability: value } };
        const book = normalizeBook({ entries }, 'A');
        const expected = { probability, useProbability: enabled };
        assert.deepEqual(book.entries[0].extensions, expected);
        const portable = { entries: [{ content: '', extensions: { ...expected, useProbability: value } }] };
        assert.deepEqual(normalizeBook(portable, 'A').entries[0].extensions, expected);
        assert.deepEqual(normalizeBook(clone(book), 'A'), book);
    }
});

test('a negative recursion level still waits for recursion and keeps its order on either side of a card', () => {
    const levels = [-Number.MAX_SAFE_INTEGER, -2, -0.5, 0, 0.5, 1, true, false];
    const local = levels.map((level, uid) => ({ uid, content: 'river', key: ['Blue'], delayUntilRecursion: level }));
    const card = levels.map((level, id) => ({ ...lore.entries[1], id, extensions: { delay_until_recursion: level } }));
    for (const entries of [local, card]) {
        const book = normalizeBook({ entries }, 'A');
        assert.deepEqual(book.entries.map(e => e.extensions.delay_until_recursion), levels);
        assert.deepEqual(normalizeBook(clone(book), 'A'), book);
    }
    const fields = { delay_until_recursion: -1, scan_depth: -1, sticky: -1, cooldown: -1, delay: -1, depth: -1, role: -1 };
    const read = entry => normalizeBook({ entries: [{ content: '', ...entry, extensions: fields }] }, 'A').entries[0];
    assert.deepEqual(read({ keys: [], position: 'before_char' }).extensions, { scan_depth: 0, delay_until_recursion: -1 });
    for (const entry of [{ keys: ['Blue'] }, { position: 'after_char' }, { keys: ['Blue'], position: 'outside' },
        { keys: 'Blue', position: 'after_char' }, { keys: [true, 'Blue'], position: 'before_char' }]) {
        assert.deepEqual(read(entry).extensions, {});
    }
    for (const value of [-(2 ** 53), 2 ** 53, NaN, Infinity, -Infinity, {}, [1]]) {
        const entries = [{ ...lore.entries[1], extensions: { ...fields, delay_until_recursion: value, scan_depth: value } }];
        assert.deepEqual(normalizeBook({ entries }, 'A').entries[0].extensions, {});
    }
});

test('fractional recursion levels retain their order through a native and portable round trip', () => {
    const levels = [1.5, 1, 0.5, 0, true, false];
    const entries = levels.map((delayUntilRecursion, uid) => ({ uid, key: [], content: '', delayUntilRecursion }));
    const book = normalizeBook({ entries }, 'A');
    assert.deepEqual(book.entries.map(e => e.extensions.delay_until_recursion), levels);
    assert.deepEqual(normalizeBook(clone(book), 'A'), book);
    for (const invalid of [NaN, Infinity, -Infinity, -(2 ** 53), '-1', '1.5', {}, [1]]) {
        const [item] = normalizeBook({ entries: [{ ...entries[0], delayUntilRecursion: invalid }] }, 'A').entries;
        assert.equal(item.extensions.delay_until_recursion, undefined);
    }
});

test('CC book keeps text, order, activation and explicit zero/false options', () => {
    const input = clone(lore);
    input.extensions = { other: 'SKIP' };
    input.token_budget = 0;
    input.scan_depth = 3;
    input.recursive_scanning = false;
    Object.assign(input.entries[1], { enabled: false, case_sensitive: false, use_regex: false, insertion_order: 0 });
    Object.assign(input.entries[1].extensions, { probability: 0, useProbability: false, sticky: 0, display_index: 0 });
    const before = clone(input);
    const book = normalizeBook(input, 'untitled');
    assert.deepEqual(input, before);
    assert.equal(book.name, lore.name);
    assert.deepEqual(book.extensions, {});
    assert.equal(book.scan_depth, 3);
    assert.equal(book.token_budget, 0);
    assert.equal(book.recursive_scanning, false);
    const [first, second] = book.entries;
    assert.equal(first.id, 10);
    assert.equal(first.content, lore.entries[0].content);
    assert.equal(first.constant, true);
    assert.equal(first.position, 'before_char');
    assert.deepEqual(second.keys, lore.entries[1].keys);
    assert.equal(second.enabled, false);
    assert.equal(second.use_regex, false);
    assert.equal(second.case_sensitive, false);
    assert.equal(second.insertion_order, 0);
    assert.equal(second.position, 'after_char');
    assert.deepEqual(second.extensions, { ...input.entries[1].extensions, case_sensitive: false });
    assert.deepEqual(normalizeBook(clone(book), ''), book);
});

test('native keyed JSON converts to portable fields without stale originalData', () => {
    const input = clone(native);
    input.originalData = { scan_depth: 8, entries: [{ content: 'SKIP' }], extensions: { unknown: 'SKIP' } };
    const a = input.entries[4];
    Object.assign(a, {
        disable: true, position: 4, role: 1, probability: 43.5, selectiveLogic: 3, useProbability: false,
        delayUntilRecursion: true, excludeRecursion: false, preventRecursion: true, displayIndex: 32,
        vectorized: true, ignoreBudget: true, group: 'main', groupWeight: 70,
        groupOverride: true, useGroupScoring: false, scanDepth: 0, sticky: 9, cooldown: 1, delay: 2,
        matchCharacterDescription: true, matchCharacterDepthPrompt: false, matchCharacterPersonality: true,
        matchScenario: false, matchPersonaDescription: true, matchCreatorNotes: false, outletName: 'entry',
        automationId: 'SKIP', triggers: ['SKIP'], characterFilter: ['SKIP'], extensions: { extra: 'SKIP' },
    });
    const result = normalizeBook(input, '本机');
    assert.equal(result.name, '本机');
    assert.equal(result.scan_depth, 8);
    assert.deepEqual(result.extensions, {});
    assert.doesNotMatch(JSON.stringify(result), /SKIP|automation|triggers|characterFilter/);
    const [entry] = result.entries;
    assert.equal(entry.id, 4);
    assert.equal(entry.use_regex, true);
    assert.equal(entry.enabled, false);
    assert.equal(entry.selective, true);
    assert.equal(entry.content, a.content);
    assert.equal(entry.insertion_order, a.order);
    assert.deepEqual(entry.keys, a.key);
    assert.deepEqual(entry.secondary_keys, a.keysecondary);
    assert.deepEqual(entry.extensions, {
        position: 4, role: 1, probability: 43.5, selectiveLogic: 3, useProbability: false, depth: 2,
        delay_until_recursion: true, exclude_recursion: false, prevent_recursion: true, display_index: 32,
        vectorized: true, ignore_budget: true, group: 'main', group_weight: 70,
        group_override: true, use_group_scoring: false, scan_depth: 0, sticky: 9, cooldown: 1, delay: 2,
        match_character_description: true, match_character_depth_prompt: false, match_character_personality: true,
        match_scenario: false, match_persona_description: true, match_creator_notes: false, outlet_name: 'entry',
        case_sensitive: false, match_whole_words: false,
    });
    assert.deepEqual(normalizeBook(clone(result), ''), result);
});

test('native rows in an array, recursion levels, and standard keys in a keyed object', () => {
    const mixed = normalizeBook({ entries: [
        { ...native.entries[4], delayUntilRecursion: 3, selective: false },
        { content: '', extensions: { delay_until_recursion: false } },
    ] }, 'A');
    assert.equal(mixed.entries[0].selective, false);
    assert.equal(mixed.entries[0].extensions.delay_until_recursion, 3);
    assert.equal(mixed.entries[1].extensions.delay_until_recursion, false);
    const input = { entries: { 8: { content: 'memo', keys: ['A'], enabled: false, position: 'after_char' } } };
    const [row] = normalizeBook(input, 'B').entries;
    assert.deepEqual(row.keys, ['A']);
    assert.equal(row.position, 'after_char');
    assert.equal(row.enabled, false);
});

test('invalid and repeated IDs never replace a different entry, including later valid IDs', () => {
    const ids = [undefined, 0, 8, 8, 1, -4, 3.14, '__proto__', Number.MAX_SAFE_INTEGER + 3];
    const raw = { entries: ids.map((id, i) => ({ id, content: 'Row ' + i })) };
    const rows = normalizeBook(raw, 'A').entries;
    assert.equal(rows[1].id, 0);
    assert.equal(rows[2].id, 8);
    assert.equal(rows[4].id, 1);
    assert.equal(new Set(rows.map(row => row.id)).size, ids.length);
    rows.forEach((row, i) => {
        assert.ok(Number.isSafeInteger(row.id) && row.id >= 0);
        assert.equal(row.content, raw.entries[i].content);
    });
});

test('only documented primitive options are copied from a card', () => {
    const data = {
        entries: [{
            keys: [true, 'literal', {}, null], secondary_keys: ['secondary', 7], content: 'Text {{macro}}',
            extensions: { position: 99, role: -1, selectiveLogic: 5, group: {}, group_override: 'true',
                exclude_recursion: [true], scan_depth: -1, match_whole_words: null, automation_id: 'SKIP',
                triggers: ['SKIP'], extra: 'SKIP', match_character_description: true },
        }],
    };
    const [entry] = normalizeBook(data, 'A').entries;
    assert.deepEqual(entry.extensions, { match_character_description: true });
    assert.deepEqual(entry.keys, ['literal']);
    assert.deepEqual(entry.secondary_keys, ['secondary']);
    assert.equal(entry.content, 'Text {{macro}}');
});

test('viewpoint changes only content and key text, and never modifies the source book', () => {
    const book = normalizeBook({
        name: '{{char}}',
        entries: [{ keys: ['{{char}}'], secondary_keys: ['{{user}}'], comment: '{{char}}', content: '{{user}} / {{char}}' }],
    }, 'fallback');
    const before = clone(book);
    const swap = s => s.replace(/\{\{(char|user)\}\}/g, (_, who) => who === 'char' ? '{{user}}' : '{{char}}');
    const converted = orientBook(book, swap);
    assert.deepEqual(book, before);
    assert.deepEqual(converted.extensions, {});
    assert.equal(converted.name, '{{char}}');
    assert.equal(converted.entries[0].comment, '{{char}}');
    assert.equal(converted.entries[0].content, '{{char}} / {{user}}');
    assert.deepEqual(converted.entries[0].keys, ['{{user}}']);
    assert.deepEqual(converted.entries[0].secondary_keys, ['{{char}}']);
    assert.deepEqual(orientBook(converted, swap), book);
});

test('validation accepts empty books but rejects missing content and oversized lists', () => {
    for (const input of [null, {}, { entries: 'text' }, { entries: [{}] }, { entries: { 2: { content: {} } } }]) {
        assert.throws(() => normalizeBook(input, 'A'), /badBook/);
    }
    assert.deepEqual(normalizeBook({ entries: [] }, 'A'), { name: 'A', entries: [], extensions: {} });
    assert.deepEqual(normalizeBook({ entries: {} }, 'B'), { name: 'B', entries: [], extensions: {} });
    assert.throws(() => normalizeBook({ entries: Array(5001).fill({ content: '' }) }, 'A'), /tooMuchText/);
});

test('portable filenames handle Unicode normalization, device names, unsafe characters and duplicates', () => {
    assert.equal(uniqueBook(' Café.json ', ['CAFE\u0301', 'café (2)', 'café (3).']), 'Café (4)');
    assert.equal(uniqueBook('Ａ', ['a']), 'Ａ (2)');
    for (const value of ['NUL', 'Com1', 'LPT²', 'aux.txt', 'con', 'CONIN$', 'PRN .txt']) {
        assert.match(uniqueBook(value, []), /^_/);
    }
    const cleaned = uniqueBook('..\\foo/bar\u0080\u202e:*?"<>|. ', []);
    assert.doesNotMatch(cleaned, /[\\/:*?"<>|\u0080\u202e]|^\.|[. ]$/);
    assert.ok(uniqueBook('...', []).length);
    for (const name of ['文'.repeat(160), '😀'.repeat(150), 'a'.repeat(59) + '😀', 'a\ud83d\ud83d']) {
        const safe = uniqueBook(name, []);
        const copy = uniqueBook(name, [safe]);
        assert.notEqual(copy, safe);
        assert.ok(Buffer.byteLength(copy + '.json') <= 255);
        assert.ok(copy.isWellFormed());
    }
});
