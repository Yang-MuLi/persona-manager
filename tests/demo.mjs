export const lore = {
    name: '档案室', extensions: {},
    entries: [
        { id: 10, keys: [], comment: '职位', content: '{{char}} 负责保存航海日志。',
            constant: true, enabled: true, insertion_order: 110, position: 'before_char',
            extensions: { position: 0, probability: 100, useProbability: true, depth: 4 } },
        { id: 14, keys: ['日志', '航图'], comment: '记录', content: '航图按日期归档。',
            secondary_keys: [], enabled: true, insertion_order: 90, position: 'after_char',
            extensions: { position: 1, probability: 100, match_whole_words: false } },
    ],
};
export const native = {
    entries: {
        4: { uid: 4, key: ['地图'], keysecondary: ['纸'], selective: true, comment: '地图',
            content: '地图采用蓝色标记。', order: 88, position: 1, disable: false,
            probability: 95, useProbability: true, depth: 2, matchWholeWords: false, caseSensitive: false },
    },
};
export const v2 = {
    spec: 'chara_card_v2', spec_version: '2.0',
    data: {
        name: '林舟', description: '{{char}} 是港口的档案员，熟悉旧航线。', personality: '细心，喜欢整理地图。', character_book: lore,
        scenario: 'SKIP_SCENARIO', first_mes: 'SKIP_FIRST', alternate_greetings: ['SKIP_ALT'],
        mes_example: 'SKIP_EX', creator_notes: 'SKIP_NOTES', system_prompt: 'SKIP_SYS',
        post_history_instructions: 'SKIP_POST', tags: [], creator: '', character_version: '1.0', extensions: {},
    },
};
export const v3 = { ...v2, spec: 'chara_card_v3', spec_version: '3.0' };
