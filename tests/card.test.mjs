import test from 'node:test';
import assert from 'node:assert/strict';
import {
    cardExtras, tagKey, notesLimit, tagLimit, tagsLimit,
    emptyProfile, extract, fileLabel, forCharacter, hasOtherMacros, mayRenameCharacter, placement, selectText, turn,
} from '../dist/profile.js';
import { normalizeBook, orientBook } from '../dist/lore.js';
import { v2, v3, lore } from './demo.mjs';
import { gallerySearch, sameNameNumbers } from '../dist/views.js';

test('same names receive distinct markers independent of search results and sort order', () => {
    const items = ['Café', '林舟', 'CAFE\u0301', '林舟', '海图'].map((name, i) => ({
        id: String(i), user: { ...emptyProfile(), name }, world: '',
    }));
    const before = structuredClone(items);
    const markers = sameNameNumbers(items);
    assert.deepEqual(items.map(x => markers.get(x.id)), ['#1', '#1', '#2', '#2', undefined]);
    assert.deepEqual(items.slice(2,4).reverse().map(x => markers.get(x.id)), ['#2', '#2']);
    assert.deepEqual(items, before);
});

test('an oversized optional personality can be skipped without losing a usable profile', () => {
    const card = extract({ name: 'A', description: '{{char}} writes.', personality: 'p'.repeat(256001) });
    assert.equal(card.personalitySkipped, true);
    assert.equal(card.personality, '');
    assert.equal(selectText(card, false, true), '{{user}} writes.');
    assert.equal(selectText(extract({ name: 'A', description: '  \n\t' }), true, true), '  \n\t');
});

test('V1 reads top-level identity and keeps optional personality separate', () => {
    const card = extract({ name: '  Lee  ', description: '{{char}} writes.', personality: 'Quiet.', first_mes: 'SKIP' });
    assert.equal(card.format, 'V1');
    assert.deepEqual(card.profile, { ...emptyProfile(), name: 'Lee', body: '{{char}} writes.' });
    assert.equal(selectText(card, false, false), '{{char}} writes.');
    assert.equal(selectText(card, true, false), '{{char}} writes.\n\nQuiet.');
    assert.equal(selectText(card, false, true), '{{user}} writes.');
    assert.equal(selectText(card, true, true), '{{user}} writes.\n\nQuiet.');
});

test('V2 and V3 prefer nested identity and discard non-persona fields and foreign extensions', () => {
    for (const [expected, input] of [['V2', v2], ['V3', v3]]) {
        const card = extract({
            ...input, name: 'SKIP_ROOT_NAME', description: 'SKIP_ROOT_BODY',
            data: {
                ...input.data, nickname: 'SKIP_NICK', creator: 'SKIP_CREATOR',
                extensions: {
                    world: 'SKIP_LOCAL_LINK', other: { note: 'SKIP_EXTENSION' },
                    personaManager: { version: 99, caption: 'SKIP_FUTURE', depth: 48 },
                },
            },
        });
        assert.equal(card.format, expected);
        assert.equal(card.fromManager, false);
        const { notes, ...profile } = card.profile;
        assert.equal(notes, input.data.creator_notes);
        assert.deepEqual(profile, { ...emptyProfile(), name: input.data.name, body: input.data.description });
        assert.equal(card.personality, input.data.personality);
        assert.equal(card.book.name, lore.name);
        assert.doesNotMatch(JSON.stringify({ ...card, profile }), /SKIP/);
        assert.doesNotMatch(selectText(card, true, true), /SKIP/);
    }
});

test('legacy and nested cards resolve metadata without reviving explicitly cleared fields', () => {
    const old = { name: 'A', creatorcomment: 'Old', creator_notes: 'Alias', tags: '  Café, , CAFE\u0301, 远航, ' };
    const expected = { ...emptyProfile(), name: 'A', notes: 'Old', tags: ['Café', '远航'] };
    assert.deepEqual(extract(old).profile, expected);
    assert.equal(extract({ name: 'A', creator_notes: 'Alias' }).profile.notes, 'Alias');
    for (const spec of ['chara_card_v2', 'chara_card_v3']) {
        const card = { ...old, spec, data: { name: 'A' } };
        assert.deepEqual(extract(card).profile, expected);
        card.data.creator_notes = 'New';
        card.data.tags = ['  City, coast  ', 'city, COAST', 'role'];
        assert.deepEqual(extract(card).profile, { ...expected, notes: 'New', tags: ['City, coast', 'role'] });
        card.data.creator_notes = '';
        card.data.tags = [];
        assert.deepEqual(extract(card).profile, { ...emptyProfile(), name: 'A' });
    }
});

test('a compatibility card missing data.name borrows only the name and never shares its retired mirror', () => {
    const legacy = {
        name: '  青葵  ', description: 'OLD_BODY', personality: 'OLD_PERSONALITY',
        creatorcomment: 'OLD_NOTES', creator_notes: 'OLD_ALIAS', tags: ['OLD_TAG'],
        character_book: { name: 'OLD_BOOK', entries: [] },
        extensions: { personaManager: { version: 1, caption: 'OLD_TITLE' } },
    };
    for (const [spec, format] of [['chara_card_v2', 'V2'], ['chara_card_v3', 'V3'], [undefined, 'V2']]) {
        for (const extra of [{ creator_notes: '', tags: [] }, {}]) {
            const input = { ...legacy, spec, data: { description: '新的公开描述', personality: '', ...extra } };
            const before = structuredClone(input);
            const card = extract(input);
            assert.equal(card.format, format);
            assert.deepEqual(card.profile, { ...emptyProfile(), name: '青葵', body: '新的公开描述' });
            assert.equal(card.fromManager, false);
            assert.equal(card.book, undefined);
            const shared = forCharacter({ ...card.profile, body: selectText(card, true, true) }, card.book);
            assert.equal(shared.data.description, '新的公开描述');
            assert.equal(shared.data.creator_notes, '');
            assert.deepEqual(shared.data.tags, []);
            assert.doesNotMatch(JSON.stringify({ card, shared }), /OLD_/);
            assert.deepEqual(input, before);
        }
    }
    const input = { ...legacy, spec: 'chara_card_v3', data: {
        description: '', personality: '公开性格', creator_notes: '公开注释', tags: ['公开标签'], character_book: lore,
    } };
    const card = extract(input);
    assert.equal(selectText(card, true, false), '公开性格');
    assert.equal(card.profile.notes, '公开注释');
    assert.deepEqual(card.profile.tags, ['公开标签']);
    assert.equal(card.book.name, lore.name);
    for (const name of ['', null, '   ', 7]) {
        assert.throws(() => extract({ ...input, data: { ...input.data, name } }), /noName/);
    }
    assert.throws(() => extract({ spec: input.spec, data: input.data }), /noName/);
    assert.equal(extract({ ...legacy, data: { unrelated: true } }).format, 'V1');
});

test('conflicting names never attach retired outer notes or tags to the new identity', () => {
    for (const card of [v2, v3, {}]) {
        const mirror = { ...card, name: '旧姓名', creatorcomment: 'OLD_NOTE', creator_notes: 'OLD_ALIAS', tags: ['OLD_TAG'] };
        const current = { name: '新姓名', description: '新正文' };
        for (const extra of [{}, { creator_notes: null, tags: null }, { creator_notes: '', tags: [] }]) {
            const source = { ...mirror, data: { ...current, ...extra } };
            const { profile } = extract(source);
            assert.deepEqual(profile, { ...emptyProfile(), name: '新姓名', body: '新正文' });
            const exported = forCharacter(profile);
            assert.equal(exported.data.creator_notes, '');
            assert.deepEqual(exported.data.tags, []);
            assert.doesNotMatch(JSON.stringify(exported), /OLD_/);
        }
        const keep = extract({ ...mirror, data: { ...current, creatorcomment: '新备注', tags: ['新标签'] } });
        assert.equal(keep.profile.notes, '新备注');
        assert.deepEqual(keep.profile.tags, ['新标签']);
        assert.equal(extract({ ...mirror, name: ' 新姓名 ', data: current }).profile.notes, 'OLD_NOTE');
        assert.equal(extract({ creatorcomment: '共享备注', data: current }).profile.notes, '共享备注');
    }
});

test('only explicit null that actually restores outer notes or tags needs a legacy warning', () => {
    for (const spec of ['chara_card_v2', 'chara_card_v3']) {
        const read = (fields, name = '海岬') => extract({
            spec, name, creatorcomment: 'Old note', tags: ['Old tag'], data: { name: '海岬', ...fields },
        });
        const inherited = read({ creator_notes: null, tags: null });
        assert.equal(inherited.legacyExtras, true);
        assert.equal(inherited.profile.notes, 'Old note');
        assert.deepEqual(inherited.profile.tags, ['Old tag']);
        assert.equal(inherited.extrasLimited, undefined);
        assert.equal(read({ tags: null }).legacyExtras, true);
        assert.equal(read({ creator_notes: null }).legacyExtras, true);
        assert.equal(read({ creatorcomment: null }).legacyExtras, true);
        assert.equal(read({ creator_notes: null, tags: null }, 'Other').legacyExtras, undefined);
        assert.equal(read({ creator_notes: null, creatorcomment: 'Inner' }).legacyExtras, undefined);
        assert.equal(read({ creator_notes: '', tags: [] }).legacyExtras, undefined);
        assert.equal(read({}).legacyExtras, undefined);
        assert.equal(read({}).profile.notes, 'Old note');
        assert.equal(extract(forCharacter(inherited.profile)).legacyExtras, undefined);
    }
});

test('native import warns at the download byte budget without changing the embedded name', () => {
    for (const [name, risk] of [['a'.repeat(160), false], ['月'.repeat(76), false], ['月'.repeat(76) + 'a', true],
        ['🐈'.repeat(57), false], ['🐈'.repeat(58), true], ['月'.repeat(84), true], ['月'.repeat(85), true]]) {
        assert.equal(mayRenameCharacter(name), risk);
        assert.equal(forCharacter({ ...emptyProfile(), name }).data.name, name);
        assert.ok(Buffer.byteLength(fileLabel(name)) <= 232);
    }
});

test('declared V2 or V3 needs an object payload even with a readable top-level mirror', () => {
    const old = { name: '旧卡', description: '撤回的正文', creatorcomment: '旧备注' };
    for (const spec of ['chara_card_v2', 'chara_card_v3']) {
        for (const field of [{}, ...[null, false, 0, 'invalid', []].map(data => ({ data }))]) {
            assert.throws(() => extract({ spec, ...old, ...field }), { message: 'badText' });
        }
        assert.equal(extract({ ...old, spec, data: { description: '新正文' } }).profile.body, '新正文');
    }
    assert.equal(extract({ ...old, data: null }).format, 'V1');
});

test('legacy participant markers prompt review without changing the role swap grammar', () => {
    for (const name of ['USER', 'Bot', 'char', 'GROUP', 'charIfNotGroup']) {
        const marker = '<' + name + '>';
        assert.equal(hasOtherMacros(marker), true);
        assert.equal(hasOtherMacros('{{char}} ' + marker), true);
        assert.equal(turn('{{char}} ' + marker), '{{user}} ' + marker);
    }
    assert.equal(hasOtherMacros('<character> <username> < bot > {{ USER }} {{char}}'), false);
});

test('legacy tag strings use typed delimiters while commas in tag arrays stay literal', () => {
    const input = ' 航海，地图,旧港，,\r\n航海\n Cafe\u0301，Café，';
    for (const source of [{ name: 'A', tags: input }, { data: { name: 'A', tags: input } },
        { spec: 'chara_card_v3', data: { name: 'A' }, tags: input }]) {
        const result = extract(source);
        assert.equal(result.extrasLimited, undefined);
        assert.deepEqual(result.profile.tags, ['航海', '地图', '旧港', 'Café']);
        assert.deepEqual(extract(forCharacter(result.profile)).profile.tags, result.profile.tags);
    }
    const tags = ['航海，地图', 'City, coast', '旧港'];
    assert.deepEqual(cardExtras(null, tags), { tags });
    const many = Array.from({ length: tagsLimit + 1 }, (_, i) => String(i));
    assert.deepEqual(cardExtras(null, many.join('，')), { tags: many.slice(0, tagsLimit), limited: true });
});

test('title, notes and tags round-trip independently of the prompt and of role inversion', () => {
    const profile = {
        ...emptyProfile(), name: 'A', title: 'Captain', body: '{{user}} meets {{char}}.',
        notes: '  {{char}} <b>Notes</b>\r\n{{user}} {{date}}  ', tags: ['A, B', '{{char}}', '{{user}}', '📚'],
    };
    const card = forCharacter(profile);
    assert.deepEqual(card.data.tags, profile.tags);
    assert.notEqual(card.data.tags, profile.tags);
    assert.equal(card.data.creator_notes, profile.notes);
    assert.equal(card.data.description, '{{char}} meets {{user}}.');
    assert.deepEqual(card.data.extensions.personaManager, { version: 1, caption: 'Captain', position: 0, depth: 2, role: 0 });
    const result = extract(JSON.parse(JSON.stringify(card)));
    assert.deepEqual({ ...result.profile, body: selectText(result, true, true) }, profile);
    assert.equal(result.extrasLimited, undefined);
});

test('common and mixed-script tags use identical normalization in storage and search', () => {
    const values = ['A', 'Z-9', '海湾a B', '\u3400a\u9fff', 'Résumé', 'Cafe\u0301', 'ßA', 'İ', 'K', 'Σς', 'Ａ', '🌊海', '가', '金'];
    for (const v of values) {
        const key = v.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC');
        assert.equal(tagKey(' ' + v + ' '), key);
        assert.deepEqual(cardExtras(undefined, [v, key]), { tags: [v.normalize('NFC')] });
    }
    assert.notEqual(tagKey('Ａ'), tagKey('A'));
});

test('extras keep the first normalized spelling, discard unsafe tags and ignore foreign objects', () => {
    assert.equal(tagKey(' Café '), tagKey('CAFE\u0301'));
    assert.equal(tagKey('Straße'), tagKey('STRASSE'));
    assert.deepEqual(cardExtras('  \n', ' , , '), {});
    assert.deepEqual(cardExtras('  x  ', ['A, B', 'a, b', 'Cafe\u0301', '👩‍🚀', '  ']),
        { notes: '  x  ', tags: ['A, B', 'Café', '👩‍🚀'] });
    const bad = ['a\x00b', 'x\ny', '\ta', 'b\r', '\u200eA', 'B\u202e', 'x\u2066y', 'x\u200by',
        '\u200d', '\u200d \ufe0f', '\ud800', {}, 42, null];
    assert.deepEqual(cardExtras({ notes: 'foreign' }, [...bad, 'Good']), { tags: ['Good'], limited: true });
    const card = extract({ name: 'A', description: 'Body', creator_notes: ['foreign'], tags: [{}] });
    assert.equal(card.extrasLimited, true);
    assert.deepEqual(card.profile, { ...emptyProfile(), name: 'A', body: 'Body' });
});

test('oversized extras do not discard a usable profile and large delimited tag lists are bounded', () => {
    assert.deepEqual([notesLimit, tagsLimit, tagLimit], [256000, 128, 100]);
    const notes = 'n'.repeat(notesLimit);
    const tags = Array.from({ length: tagsLimit }, (_, i) => String(i).padStart(tagLimit, 'x'));
    const profile = { ...emptyProfile(), name: 'A', notes, tags };
    assert.deepEqual(extract(forCharacter(profile)).profile, profile);
    assert.deepEqual(cardExtras(null, [...tags, tags[0]]), { tags });
    assert.deepEqual(cardExtras(null, ['e\u0301'.repeat(tagLimit)]), { tags: ['é'.repeat(tagLimit)] });
    const source = 'x'.repeat(500000) + ',' + tags.join(',') + ',extra' + ',a'.repeat(200000);
    const result = extract({ name: 'A', creatorcomment: notes + '!', tags: source, description: 'Body' });
    assert.equal(result.extrasLimited, true);
    assert.deepEqual(result.profile, { ...emptyProfile(), name: 'A', body: 'Body', tags });
    assert.deepEqual(cardExtras(null, [...tags, 'one more']), { tags, limited: true });
    assert.deepEqual(cardExtras(notes + '!', ['x'.repeat(tagLimit + 1), 'end']), { tags: ['end'], limited: true });
});

test('description and personality stay readable when duplicated, blank or missing', () => {
    const one = extract({ name: 'A', description: 'A\nB', personality: ' A\nB  ' });
    assert.equal(selectText(one, true, false), 'A\nB');
    assert.equal(selectText(extract({ name: 'A', personality: 'Only' }), true, false), 'Only');
    assert.equal(selectText(extract({ name: 'A', description: {}, personality: [] }), true, false), '');
    assert.equal(selectText(extract({ name: 'A', description: ' X \n\nY ' }), true, false), ' X \n\nY ');
});

test('personality merging compares visible line endings and swapped name macros without rewriting the description', () => {
    for (const a of ['\r', '\r\n', '\n']) for (const b of ['\r', '\r\n', '\n']) {
        const description = '  {{ Char }} 给 {{user}}' + a + 'Tea  ';
        const read = personality => extract({ name: 'A', description, personality });
        const same = read(description.replace(a, b).trim());
        assert.equal(selectText(same, true, false), description);
        assert.equal(selectText(same, true, true), turn(description));
        const casing = '{{ CHAR }} 给 {{User}}' + b + 'Tea';
        const other = read(casing);
        assert.equal(selectText(other, true, true), turn(description));
        assert.equal(selectText(other, true, false), description + '\n\n' + casing);
        assert.equal(selectText(other, false, false), description);
        for (const distinct of [casing.replace('Tea', 'tea'), casing.replace('User', 'CHAR'), casing.replace('User', 'date')]) {
            assert.equal(selectText(read(distinct), true, true), turn(description + '\n\n' + distinct));
        }
    }
    const body = '{{char}}' + 'a'.repeat(129000);
    const card = extract({ name: 'A', description: body, personality: body.replace('char', 'CHAR') });
    assert.equal(selectText(card, true, true), turn(body));
    assert.throws(() => selectText(card, true, false), /tooMuchText/);
});

test('role inversion changes both sides once and leaves other literal macros for review', () => {
    const source = '{{char}}→{{user}}\n{{user}}+{{char}} | {{date}} <tag> & "quoted"';
    const inverse = '{{user}}→{{char}}\n{{char}}+{{user}} | {{date}} <tag> & "quoted"';
    assert.equal(turn(source), inverse);
    assert.equal(turn(inverse), source);
    assert.equal(turn('{{ChAr}} / {{USER}}'), '{{user}} / {{char}}');
    assert.equal(hasOtherMacros('{{Char}} and {{USER}}'), false);
    assert.equal(hasOtherMacros(source), true);
});

test('spaced name macros swap in description, personality and both book key lists without false warnings', () => {
    const input = {
        name: '阿澄', description: '{{ char }} 给 {{USER}} 送午餐。', personality: '{{\tChAr}} 喜欢 {{user　}}。',
        creator_notes: '{{ char }} 是旧友。', tags: ['{{ user }}'],
        character_book: { name: '便当', entries: [{
            name: '{{ char }}', comment: '{{ user }}', content: '{{ char }} 给 {{user}} 准备便当。',
            keys: ['{{char}}', '{{ Char }}'], secondary_keys: ['{{user}}', '{{ user }}'],
        }] },
    };
    const card = extract({ data: input });
    const original = input.description + '\n\n' + input.personality;
    assert.equal(hasOtherMacros(original), false);
    assert.equal(selectText(card, true, false), original);
    assert.equal(selectText(card, false, true), '{{ user }} 给 {{char}} 送午餐。');
    const body = selectText(card, true, true);
    assert.equal(body, '{{ user }} 给 {{char}} 送午餐。\n\n{{\tuser}} 喜欢 {{char　}}。');
    const local = orientBook(card.book, turn);
    const [entry] = local.entries;
    assert.equal(entry.content, '{{ user }} 给 {{char}} 准备便当。');
    assert.deepEqual(entry.keys, ['{{user}}', '{{ user }}']);
    assert.deepEqual(entry.secondary_keys, ['{{char}}', '{{ char }}']);
    assert.equal(entry.name, '{{ char }}');
    assert.equal(entry.comment, '{{ user }}');
    const exported = forCharacter({ ...card.profile, body }, local);
    assert.equal(exported.data.creator_notes, input.creator_notes);
    assert.deepEqual(exported.data.tags, input.tags);
    const again = extract(exported);
    assert.equal(selectText(again, true, true), body);
    assert.deepEqual(orientBook(again.book, turn), local);
    for (const other of ['{{ charName }}', '{{ user::foo }}', '{{char a}}', '{{ date }}', '{{ user_1 }}', '{{ $user }}']) {
        assert.equal(hasOtherMacros('{{ user }}' + other), true);
        assert.equal(turn(other), other);
    }
});

test('invalid embedded book leaves an otherwise usable card and a warning', () => {
    const broken = extract({ ...v3, data: { ...v3.data, character_book: { entries: [null] } } });
    assert.equal(broken.brokenBook, true);
    assert.equal(broken.book, undefined);
    assert.equal(broken.profile.body, v3.data.description);
    const plain = extract({ name: 'A' });
    assert.equal(plain.brokenBook, false);
    assert.equal(plain.book, undefined);
});

test('portable V2 has required blank fields, no local links and recoverable manager metadata', () => {
    const profile = { name: '海图员', title: 'Map keeper', body: '{{user}} visits {{char}}.', position: 4, depth: 27, role: 1 };
    const result = forCharacter({ ...profile, id: 'SKIP_ID', world: 'SKIP_BOOK', chat: 'SKIP_CHAT', connections: ['SKIP_LINK'] });
    assert.equal(result.spec, 'chara_card_v2');
    assert.equal(result.spec_version, '2.0');
    assert.equal(result.data.name, profile.name);
    assert.equal(result.data.description, '{{char}} visits {{user}}.');
    for (const key of ['personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt',
        'post_history_instructions', 'creator', 'character_version']) {
        assert.equal(result.data[key], '', key);
    }
    assert.deepEqual(result.data.tags, []);
    assert.deepEqual(result.data.alternate_greetings, []);
    assert.equal(Object.hasOwn(result.data, 'character_book'), false);
    assert.doesNotMatch(JSON.stringify(result), /SKIP/);
    const imported = extract(result);
    assert.equal(imported.fromManager, true);
    assert.deepEqual({ ...imported.profile, body: selectText(imported, true, true) }, profile);
});

test('optional character book inverts content and keys without modifying the local book', () => {
    const source = structuredClone(lore);
    source.entries[1].keys.push('{{user}}');
    source.entries[1].secondary_keys.push('{{char}}');
    source.entries[0].content = '{{user}} meets {{char}}.';
    const local = normalizeBook(source, 'Book');
    const before = structuredClone(local);
    const payload = forCharacter({ ...emptyProfile(), name: 'A' }, local);
    const embedded = payload.data.character_book;
    assert.equal(embedded.name, source.name);
    assert.deepEqual(embedded.extensions, {});
    assert.equal(embedded.entries.length, 2);
    assert.equal(embedded.entries[0].content, '{{char}} meets {{user}}.');
    assert.equal(embedded.entries[1].keys.at(-1), '{{char}}');
    assert.equal(embedded.entries[1].secondary_keys[0], '{{user}}');
    assert.deepEqual(local, before);
    assert.deepEqual(orientBook(extract(payload).book, turn), local);
});

test('placement is restricted to supported numeric options and valid depths', () => {
    for (const position of [0, 2, 3, 4, 9]) {
        for (const role of [0, 1, 2]) {
            for (const depth of [0, 2, 9999]) assert.deepEqual(placement(position, depth, role), { position, depth, role });
        }
    }
    for (const depth of [-1, 0.5, 10000, '2', null, NaN]) {
        assert.deepEqual(placement(42, depth, true), { position: 0, depth: 2, role: 0 });
    }
});

test('missing names and excessive identity metadata fail with readable error identifiers', () => {
    for (const bad of [null, [], {}, { name: 5 }, { name: '  ' }]) assert.throws(() => extract(bad), { message: 'noName' });
    assert.throws(() => forCharacter(emptyProfile()), { message: 'noName' });
    const longest = { ...emptyProfile(), name: 'x'.repeat(160), title: 't'.repeat(300), body: 'b'.repeat(256000) };
    assert.deepEqual(extract(forCharacter(longest)).profile, longest);
    assert.throws(() => extract({ name: longest.name + 'x' }), { message: 'longName' });
    assert.throws(() => extract({ name: 'A', description: longest.body + 'x' }), { message: 'tooMuchText' });
    assert.throws(() => forCharacter({ ...longest, title: longest.title + 'x' }), { message: 'tooMuchText' });
    assert.throws(() => forCharacter({ ...longest, body: longest.body + 'x' }), { message: 'tooMuchText' });
});

test('the two separator characters count towards the merged description limit', () => {
    const atLimit = extract({ name: 'A', description: 'x'.repeat(255997), personality: 'y' });
    assert.equal(selectText(atLimit, true, false).length, 256000);
    const overflow = extract({ name: 'A', description: 'x'.repeat(255998), personality: 'y' });
    assert.equal(selectText(overflow, false, false).length, 255998);
    assert.throws(() => selectText(overflow, true, false), { message: 'tooMuchText' });
});

test('download names are single, portable PNG filenames', () => {
    assert.equal(fileLabel(' Cafe\u0301 '), 'Café.png');
    for (const file of ['CON', 'con.foo', 'NUL', 'lPt3', 'A/B\\C', 'a<"1">?', 'A:*|', '..', 'A\u202eB']) {
        const name = fileLabel(file);
        assert.match(name, /\.png$/);
        assert.doesNotMatch(name, /[<>:"/\\|?*\x00-\x1f\u202e]|^(con|nul|lpt3)\./i);
        assert.doesNotMatch(name, /[. ]\.png$/);
    }
});

test('long PNG names respect a 255-byte filesystem and never split Unicode code points', () => {
    for (const source of ['档'.repeat(90), 'x'.repeat(89) + '📒', '图'.repeat(83) + '🚢', '📷'.repeat(80)]) {
        const name = fileLabel(source);
        assert.ok(Buffer.byteLength(name, 'utf8') <= 255);
        assert.ok(name.isWellFormed());
        assert.match(name, /\.png$/);
        assert.ok(source.startsWith(name.slice(0, -4)) && name.length > 4);
    }
});

test('batched gallery searches keep the host ranking, stable ties and only one index per batch', async t => {
    let builds = 0, scans = 0;
    class Fuse {
        constructor(rows, options) {
            assert.equal(options.shouldSort, false);
            assert.equal(options.includeScore, true);
            assert.ok(rows.length <= 500);
            builds++;
            this.rows = rows;
        }
        search(text) {
            scans++;
            return this.rows.filter(item => item.user.body.includes(text)).map(item => ({item,score:item.rank}));
        }
    }
    const { window } = globalThis;
    globalThis.window = { SillyTavern: {libs:{ Fuse }} };
    t.after(() => { if (window === undefined) delete globalThis.window; else globalThis.window = window; });
    const rows = Array.from({length:1003}, (_, i)=>({
        id:String(i), user:{...emptyProfile(), body:i%2?'深海':'返航'}, rank: (i*17)%11,
    }));
    const gallery = gallerySearch(rows);
    assert.ok(gallery.large);
    assert.equal(await gallery.run('',()=>true), rows);
    assert.equal(builds,0);
    for (const q of ['深海','返航','失踪']) {
        const expected=rows.filter(r=>r.user.body===q).sort((a,b)=>a.rank-b.rank);
        assert.deepEqual((await gallery.run(q,()=>true)).map(r=>r.id),expected.map(r=>r.id));
    }
    assert.equal(builds,3);
    assert.equal(scans,9);
    let active = true;
    assert.equal(await gallery.run('深海',()=>{const before=active; active=false;return before;}),undefined);
    assert.equal(scans,10);
});

test('large text splits early and unsupported search syntax falls back without mixing rankings', async t => {
    let hits = 0;
    const { window } = globalThis;
    globalThis.window = {SillyTavern:{libs:{Fuse:class {
        constructor(items) {this.items=items}
        search() {
            if (++hits === 2) throw Error('unsupported');
            return this.items.map(item=>({item,score:0}));
        }
    }}}};
    t.after(() => { if (window === undefined) delete globalThis.window; else globalThis.window = window; });
    const items = ['abc', 'ABcd', 'zzz'].map(name => ({user:{...emptyProfile(),name,body:'风'.repeat(42000)}}));
    const search = gallerySearch(items);
    assert.equal(search.large,true);
    assert.deepEqual(await search.run('bcd',()=>true),[items[1]]);
    assert.equal(hits,2);
    assert.deepEqual(await search.run('风'.repeat(260),()=>true),items);
    assert.equal(hits,2);
    delete globalThis.window.SillyTavern.libs;
    assert.deepEqual(await search.run('abc',()=>true),items.slice(0,2));
    assert.equal(await search.run('zzz',()=>false),undefined);
});
