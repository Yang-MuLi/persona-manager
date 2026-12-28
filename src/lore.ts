/** A portable Character Book, with no executable extension payloads. */
export type Book = {
    name: string;
    description?: string;
    extensions: Record<string, never>;
    entries: ReturnType<typeof normalizeEntry>[];
    scan_depth?: number;
    token_budget?: number;
    recursive_scanning?: boolean;
};
type Row = Record<string, unknown>;
const row = (x: unknown): Row => x && typeof x === 'object' && !Array.isArray(x) ? x as Row : {};
const label = (x: unknown) => typeof x === 'string' ? x : '';
function words(value: unknown): string[] {
    if (value == null) return [];
    // 有些编辑器把唯一的关键词直接写成字符串。保留逗号等字符，避免误拆正则。
    if (typeof value === 'string') return value.trim() ? [value] : [];
    if (!Array.isArray(value)) throw new Error('badBook');
    const result = value.filter((v): v is string => typeof v === 'string');
    if (value.length && !result.length) throw new Error('badBook');
    return result;
}
function flag(value: unknown, fallback: boolean) {
    if (value == null) return fallback;
    if (value === false || value === 0 || value === '0' || value === 'false') return false;
    if (value === true || value === 1 || value === '1' || value === 'true') return true;
    throw new Error('badBook');
}
const numberOr = (x: unknown, fallback: number) => typeof x === 'number' && Number.isFinite(x) ? x : fallback;
const natural = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

// 左边为卡片标准扩展名，右边为酒馆保存后的字段。只保留条目匹配及放置选项。
const options = Object.entries({
    position: 'position', depth: 'depth', role: 'role', probability: 'probability', useProbability: 'useProbability',
    scan_depth: 'scanDepth', match_whole_words: 'matchWholeWords', case_sensitive: 'caseSensitive',
    exclude_recursion: 'excludeRecursion', prevent_recursion: 'preventRecursion', delay_until_recursion: 'delayUntilRecursion',
    display_index: 'displayIndex', selectiveLogic: 'selectiveLogic', group: 'group', group_weight: 'groupWeight',
    group_override: 'groupOverride', use_group_scoring: 'useGroupScoring', sticky: 'sticky', cooldown: 'cooldown',
    delay: 'delay', match_persona_description: 'matchPersonaDescription', match_character_description: 'matchCharacterDescription',
    match_scenario: 'matchScenario', match_character_personality: 'matchCharacterPersonality',
    match_character_depth_prompt: 'matchCharacterDepthPrompt', match_creator_notes: 'matchCreatorNotes', outlet_name: 'outletName',
    vectorized: 'vectorized', ignore_budget: 'ignoreBudget',
});
const asBoolean = new Set(['useProbability','match_whole_words','case_sensitive','exclude_recursion','prevent_recursion',
    'group_override','use_group_scoring','match_persona_description','match_character_description','match_scenario',
    'match_character_personality','match_character_depth_prompt','match_creator_notes','vectorized','ignore_budget']);
const upper: Record<string, number> = { position: 7, role: 2, selectiveLogic: 3 };

function isNativeRow(e: Row, keyed: boolean) {
    if (e.keys == null) return keyed || 'key' in e || 'uid' in e || 'disable' in e;
    if (e.key == null) return false;
    // 两边的编辑器都可能在保存时补上另一种格式的空关键词数组。优先看 UID、
    // 原生数字位置和标准卡片 ID，不能靠某个数组是否存在来切换整个条目格式。
    if (natural(e.uid) && !natural(e.id)) return true;
    if (natural(e.id) && !natural(e.uid)) return false;
    return natural(e.position) && (keyed || natural(e.uid));
}

function sameWords(old: unknown, current: string[]) {
    if (old == null || (typeof old === 'string' && !old.trim())) return !current.length;
    if (typeof old === 'string') return current.length === 1 && old === current[0];
    return Array.isArray(old) && old.length === current.length && old.every((word, i) => word === current[i]);
}

function sameEntry(old: Row, current: Row, keys: string[], secondary: string[]) {
    // 1.20.1 的原生模板带 addMemo，转换自卡片的条目还必带 extensions。
    // 外部直接替换可能留下同 uid 的副本。先排除新建条目，连空白条目也能区分。
    if (Object.hasOwn(current, 'addMemo') && !Object.hasOwn(current, 'extensions')) return false;
    // 原生编辑器按 uid 同步和删除副本。旧书只有 id，删除后仍会残留旧副本，
    // 这时仅在正文、备忘和两组关键词都没变时才沿用副本里的额外信息。
    if (old.uid !== undefined) return old.uid === current.uid;
    return old.content === current.content && label(old.comment) === label(current.comment) &&
        sameWords(old.keys, keys) && sameWords(old.secondary_keys, secondary);
}

function normalizeEntry(e: Row, id: number, native: boolean, original?: Row) {
    if (typeof e.content !== 'string') throw new Error('badBook');
    const source = native ? e : row(e.extensions);
    const extensions: Record<string, string | number | boolean> = {};
    for (const [field, local] of options) {
        const v = source[native ? local : field];
        if (v == null) continue;
        if (asBoolean.has(field) || (field === 'delay_until_recursion' && typeof v === 'boolean')) {
            if (typeof v === 'boolean') extensions[field] = v;
        } else if (field === 'group' || field === 'outlet_name') {
            if (typeof v === 'string') extensions[field] = v;
        } else if (field === 'probability' || field === 'group_weight') {
            if (typeof v === 'number' && Number.isFinite(v)) {
                extensions[field] = Math.max(0, Math.min(field === 'probability' ? 100 : 10000, v));
            }
        } else if (natural(v) && v <= (upper[field] ?? Number.MAX_SAFE_INTEGER)) extensions[field] = v;
    }
    if (typeof e.case_sensitive === 'boolean') extensions.case_sensitive ??= e.case_sensitive;
    if (natural(e.selectiveLogic) && e.selectiveLogic <= 3) extensions.selectiveLogic ??= e.selectiveLogic;
    const after = native ? Number(extensions.position ?? 0) > 0 : e.position === 'after_char' || extensions.position === 1;
    const keys = words(native ? e.key ?? e.keys : e.keys ?? e.key);
    const secondary_keys = words(native ? e.keysecondary ?? e.secondary_keys : e.secondary_keys ?? e.keysecondary);
    // 酒馆没有单独的条目名与 priority 控件。只补齐缺少的这两项，其他字段始终取当前值。
    const previous = original && sameEntry(original, e, keys, secondary_keys) ? original : undefined;
    const name = label(Object.hasOwn(e, 'name') ? e.name : previous?.name);
    const priority = Object.hasOwn(e, 'priority') ? e.priority : previous?.priority;
    return {
        id, keys, secondary_keys,
        ...(name ? { name } : {}),
        ...(typeof priority === 'number' && Number.isFinite(priority) ? { priority } : {}),
        comment: label(e.comment) || label(e.name), content: e.content, constant: e.constant === true,
        // 混合格式可能同时提供两个方向相反的开关，任意明确的关闭都要优先。
        enabled: flag(e.enabled, true) && !flag(e.disable, false),
        selective: typeof e.selective === 'boolean' ? e.selective : native,
        insertion_order: numberOr(native ? e.order : e.insertion_order, 100),
        position: after ? 'after_char' : 'before_char',
        ...(typeof extensions.case_sensitive === 'boolean' ? { case_sensitive: extensions.case_sensitive } : {}),
        ...(typeof e.use_regex === 'boolean' ? { use_regex: e.use_regex } : native ? { use_regex: true } : {}),
        extensions,
    };
}

// 不拷贝整个 originalData，它可能含有过期正文和第三方扩展。
function scanning(data: Row) {
    return {
        ...(typeof data.description === 'string' ? { description: data.description } : {}),
        ...(natural(data.scan_depth) ? { scan_depth: data.scan_depth } : {}),
        ...(natural(data.token_budget) ? { token_budget: data.token_budget } : {}),
        ...(typeof data.recursive_scanning === 'boolean' ? { recursive_scanning: data.recursive_scanning } : {}),
    };
}

export function normalizeBook(data: unknown, fallback: string): Book {
    const raw = row(data);
    if (!raw.entries || typeof raw.entries !== 'object') throw new Error('badBook');
    const keyed = !Array.isArray(raw.entries);
    const items: unknown[] = Array.isArray(raw.entries) ? raw.entries : Object.values(raw.entries);
    if (items.length > 5000) throw new Error('tooMuchText');
    const name = label(raw.name).trim() || fallback;
    const original = keyed ? row(raw.originalData) : {};
    const metadata = new Map<number, Row | undefined>();
    if (Array.isArray(original.entries) && original.entries.length <= 5000) {
        for (const previous of original.entries) {
            const old = row(previous);
            // 同一个编号有多份副本时，无法确认哪一份属于现在的条目。
            if (natural(old.id)) metadata.set(old.id, metadata.has(old.id) ? undefined : old);
        }
    }
    // 酒馆按数字 UID 存储条目。保持有效 ID，重复或非数字的 ID 另行分配，避免后一个覆盖前一个。
    const seen = new Set<number>();
    let free = 0;
    const entries = items.map(value => {
        const e = row(value);
        const native = isNativeRow(e, keyed);
        const provided = native ? e.uid ?? e.id : e.id ?? e.uid;
        const id = natural(provided) && !seen.has(provided) ? provided : -1;
        if (id !== -1) seen.add(id);
        return normalizeEntry(e, id, native, native ? metadata.get(id) : undefined);
    });
    for (const e of entries) {
        if (e.id !== -1) continue;
        while (seen.has(free)) ++free;
        e.id = free++;
    }
    return { name, entries, extensions: {}, ...scanning(original), ...scanning(raw) };
}

export function orientBook(book: Book, transform: (s: string) => string): Book {
    return { name: book.name, extensions: {}, ...scanning(book), entries: book.entries.map(entry => ({
        ...entry, content: transform(entry.content), keys: entry.keys.map(transform), secondary_keys: entry.secondary_keys.map(transform),
    })) };
}

// Win32 设备名和大小写碰撞也要在 Linux 上处理，拷回 Windows 才能打开。
export function uniqueBook(raw: string, existing: string[]): string {
    // 60 个 UTF-16 码元最多 180 个 UTF-8 字节，为重名编号和 .json 留余量。截断后移除孤立的代理项。
    let value = raw.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '-')
        .trim().replace(/\.json$/i, '').replace(/^[. ]+/, '').slice(0, 60)
        .replace(/[\ud800-\udfff]/gu, '').replace(/[. ]+$/, '') || 'Persona Manager';
    const canonical = (s: string) => s.normalize('NFKC').toUpperCase().replace(/[. ]+$/, '');
    if (/^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|(?:COM|LPT)\d) *(?:\.|$)/.test(canonical(value))) value = '_' + value;
    const used = new Set(existing.map(canonical));
    let result = value;
    for (let n = 2; used.has(canonical(result)); n++) result = value + ' (' + n + ')';
    return result;
}
