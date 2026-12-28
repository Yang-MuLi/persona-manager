import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBook, orientBook, uniqueBook } from '../dist/lore.js';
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
