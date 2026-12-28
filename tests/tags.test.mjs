import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, localTags } from '../dist/tags.js';
import { tagMatches, gallerySearch } from '../dist/views.js';
import { shareProfile } from '../dist/library.js';
import { cardExtras, characterCount, emptyProfile, extract, forCharacter, selectText } from '../dist/profile.js';

const user = { ...emptyProfile(), name: 'Jo', title: 'Mapper', body: '{{user}} reads a chart.',
    notes: 'Creator instructions for {{char}}\n<i>unchanged</i>', tags: ['Sea', '图鉴', 'A,B'] };
const rows = [
    { id: 'a', user, world: '' },
    { id: 'b', user: { ...emptyProfile(), name: 'Jo', tags: ['SEA', 'Town'] }, world: '' },
    { id: 'c', user: { ...emptyProfile(), name: 'Jo' }, world: '' },
    { id: 'd', user: { ...emptyProfile(), name: 'Jo', tags: ['图鉴', 'Town', 'Café'] }, world: '' },
];
const matching = chosen => rows.filter(tagMatches(chosen)).map(x => x.id);

test('plain tags still validate invisible characters even when trim removes them', () => {
    for (const control of ['\t', '\n', '\r', '\ufeff', '\u2028', '\u2029', '\u200e', '\ud800']) {
        assert.deepEqual(cardExtras(null, [control + 'Sea', '书' + control, ' 角色 ', ' Sea ']),
            { limited: true, tags: ['角色', 'Sea'] });
    }
    assert.deepEqual(cardExtras(null, ['    ', '\u00a0', ' 书 ', 'a,B', 'A,b']), { tags: ['书', 'a,B'] });
});

test('counts and tag limits treat a supplementary character as one Unicode code point', () => {
    for (const value of ['', '𠮷野', '吉野', '甲🌸𠮷', 'e\u0301', '🌸'.repeat(128000), '\ud800x']) {
        assert.equal(characterCount(value), Array.from(value).length);
    }
    for (const name of ['字'.repeat(99) + '𠮷', '字'.repeat(99) + '🌸', '🌸'.repeat(100)]) {
        assert.deepEqual(cardExtras(null, name), { tags: [name] });
        assert.deepEqual(cardExtras(null, [name + '字']), { limited: true });
        assert.deepEqual(extract(forCharacter({ ...user, tags: [name] })).profile.tags, [name]);
    }
    assert.deepEqual(cardExtras('🌸'.repeat(128001), []), { limited: true });
});

test('literal labels matching the empty-state filter stay independent', () => {
    const empty = { user: emptyProfile() };
    for (const name of ['无标签', '未添加任何标签', 'Untagged', 'No tags assigned']) {
        const tagged = { user: { ...emptyProfile(), tags: [name] } };
        assert.deepEqual([empty, tagged].filter(tagMatches(null)), [empty]);
        assert.deepEqual([empty, tagged].filter(tagMatches([name])), [tagged]);
    }
});

test('all, untagged and intersection filters are exact and retain the original order', () => {
    assert.deepEqual(matching([]), ['a','b','c','d']);
    assert.deepEqual(matching(null), ['c']);
    assert.deepEqual(matching(['SEA']), ['a','b']);
    assert.deepEqual(matching(['sEa', '图鉴']), ['a']);
    assert.deepEqual(matching(['Town', '图鉴']), ['d']);
    assert.deepEqual(matching(['Cafe\u0301']), ['d']);
    assert.deepEqual(matching(['Se']), []);
    assert.deepEqual(matching(['A,B']), ['a']);
    assert.deepEqual(matching(['图鉴', 'Town', 'Sea']), []);
});

test('the picker counts saved personas including those outside the current page', () => {
    const before = structuredClone(rows);
    const { sorted, untagged } = catalog(rows);
    assert.equal(untagged, 1);
    assert.deepEqual(sorted.map(x => x.count), [2, 2, 2, 1, 1]);
    assert.equal(sorted.find(x => x.name === 'Sea').count, 2);
    assert.deepEqual(rows, before);
});

test('only exact character file links yield local suggestions, without changing native tag maps', () => {
    const source = {
        tagMap: { 'Jo.png': [0, 1, 2, 3, '4', 'missing', null], 'Jo2.png': ['other'] },
        tags: [{ id: 0, name: 'Old' }, { id: 1, name: 'old' }, { id: 2, name: 'Part,1' },
            { id: 3, name: ' ' }, { id: '4', name: '旅行' }, { id: 'other', name: 'Private' }, { name: 'No ID' }],
    };
    const before = structuredClone(source);
    assert.deepEqual(localTags('Jo.png', source), ['Old','Part,1','旅行']);
    for (const key of ['Jo', 'jo.png', 'toString', 'constructor', undefined]) {
        assert.deepEqual(localTags(key, source), []);
    }
    assert.deepEqual(localTags('Jo.png', {tagMap: {'Jo.png':'not-an-array'},tags:source.tags}), []);
    assert.deepEqual(localTags('Jo.png', {}), []);
    assert.deepEqual(source, before);
});

test('sharing flags omit creator notes and tags independently and never affect captions or the next backup', () => {
    const before = structuredClone(user);
    for (const notes of [true,false]) for (const tags of [true,false]) {
        const shared = shareProfile(user, notes, tags);
        const payload = forCharacter(shared);
        assert.equal(payload.data.creator_notes, notes ? user.notes : '');
        assert.deepEqual(payload.data.tags, tags ? user.tags : []);
        const read = extract(payload);
        assert.equal(read.profile.title, user.title);
        assert.equal(selectText(read, true, true), user.body);
        if (!notes) assert.ok(!JSON.stringify(payload).includes('Creator instructions'));
        if (!tags) assert.ok(!JSON.stringify(payload).includes('图鉴'));
        shared.tags?.push('Extra');
        assert.deepEqual(user, before);
    }
    const backup = forCharacter(user);
    assert.equal(backup.data.creator_notes, user.notes);
    assert.deepEqual(backup.data.tags, user.tags);
});

test('plain and fuzzy search both include notes and tags, with no change to the profile text', async t => {
    const previous = globalThis.window;
    t.after(() => { if (previous) globalThis.window = previous; else delete globalThis.window; });
    const search = gallerySearch(rows);
    const ids = async term => (await search.run(term, () => true)).map(r => r.id);
    globalThis.window = { SillyTavern: {} };
    assert.deepEqual(await ids('sea'), ['a', 'b']);
    assert.deepEqual(await ids('图鉴'), ['a','d']);
    assert.deepEqual(await ids('creator instructions'), ['a']);
    let keys;
    globalThis.window.SillyTavern.libs = { Fuse: class {
        constructor(_, options) { keys = options.keys; }
        search() { return []; }
    }};
    await ids('example');
    assert.deepEqual(keys, ['user.name','user.title','user.body','user.tags','user.notes']);
    assert.equal(user.body, '{{user}} reads a chart.');
});

test('both search paths match composed and decomposed text without replacing the original row', async t => {
    const previous = globalThis.window;
    t.after(() => { if (previous) globalThis.window = previous; else delete globalThis.window; });
    const raw = 'Cafe\u0301', saved = 'Café';
    const data = ['name', 'title', 'body', 'notes', 'tags'].map((key, i) => ({
        id: key, user: { ...emptyProfile(), [key]: key === 'tags' ? [saved] : i % 2 ? saved : raw },
    }));
    data.push({ id: 'no accent', user: { ...emptyProfile(), name: 'Cafe' } });
    const before = structuredClone(data);
    class Fuse {
        constructor(items, options) { this.items = items; this.keys = options.keys; }
        search(text) {
            const matches = item => this.keys.some(key => [item.user[key.split('.')[1]]].flat().some(
                value => value?.toLowerCase().includes(text)));
            return this.items.filter(matches).map(item => ({ item, score: 0 }));
        }
    }
    for (const libs of [{}, { Fuse }]) {
        globalThis.window = { SillyTavern: { libs } };
        const search = gallerySearch(data);
        for (const term of [raw, saved]) {
            const found = await search.run(term.toLowerCase(), () => true);
            assert.equal(found.length, 5);
            found.forEach((row, i) => assert.equal(row, data[i]));
            assert.equal(found.filter(tagMatches([term]))[0], data[4]);
        }
        assert.deepEqual(data, before);
    }
});
