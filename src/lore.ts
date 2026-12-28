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
    if (!value.length) return [];
    const result = value.filter((v): v is string => typeof v === 'string');
    if (!result.length) throw new Error('badBook');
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

const bool = (x: unknown) => typeof x === 'boolean' ? x : undefined;
const text = (x: unknown) => typeof x === 'string' ? x : undefined;
const integer = (max = Number.MAX_SAFE_INTEGER) => (x: unknown) => natural(x) && x <= max ? x : undefined;
const bounded = (max: number) => (x: unknown) =>
    typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(max, x)) : undefined;
const nonnegative = (x: unknown) => typeof x === 'number' && x >= 0 && x <= Number.MAX_SAFE_INTEGER ? x : undefined;
const recursion = (x: unknown) => bool(x) ?? nonnegative(x);

// /setentryfield 对原值为 null 的选项直接保存字符串。角色仍只允许整数。
const role = integer(2);
const commandRole = (x: unknown) => role(typeof x === 'string' && /^\+?\d{1,16}(?:\.0+)?$/.test(x.trim()) ? Number(x) : x);
// 扫描深度和计时保留原数值。提前取整会改变聊天切片、递归匹配或到期轮次。
function commandNumber(x: unknown) {
    if (typeof x === 'string' && /^\+?(?:\d{1,16}(?:\.\d*)?|\.\d+)$/.test(x.trim())) x = Number(x);
    return nonnegative(x);
}
// 酒馆先按真值登记黏性和冷却，再按数字计算到期轮次。命令写的 "0" 会登记，数值框写的 0 不会。
function timedEffect(x: unknown) {
    const value = commandNumber(x);
    return value === 0 && typeof x === 'string' ? '0' : value;
}
// 1.20.1 的扫描器与下拉框都按真值判断，字符串 "false" 也会开启。布尔 false 仍然关闭。
const commandFlag = (x: unknown) => typeof x === 'string' && /^(true|false|on|off|0|1)$/i.test(x.trim()) ? true : bool(x);
// Risu 导入器把 activationPercent 同时写进概率值与开关，0 表示跳过抽样。
const probabilityFlag = (x: unknown) => typeof x === 'number' && x >= 0 && x <= 100 ? x !== 0 : bool(x);

// 每个字段只登记一次卡片名、原生名和校验器，避免每条数据重复判断字段属于哪一类。
const fields = {
    position: ['position', integer(7)], depth: ['depth', nonnegative], role: ['role', commandRole],
    probability: ['probability', bounded(100)], useProbability: ['useProbability', probabilityFlag],
    scan_depth: ['scanDepth', commandNumber], match_whole_words: ['matchWholeWords', commandFlag],
    case_sensitive: ['caseSensitive', commandFlag], exclude_recursion: ['excludeRecursion', bool],
    prevent_recursion: ['preventRecursion', bool], delay_until_recursion: ['delayUntilRecursion', recursion],
    display_index: ['displayIndex', integer()], selectiveLogic: ['selectiveLogic', integer(3)],
    group: ['group', text], group_weight: ['groupWeight', bounded(10000)], group_override: ['groupOverride', bool],
    use_group_scoring: ['useGroupScoring', commandFlag], sticky: ['sticky', timedEffect], cooldown: ['cooldown', timedEffect], delay: ['delay', commandNumber],
    match_persona_description: ['matchPersonaDescription', bool], match_character_description: ['matchCharacterDescription', bool],
    match_scenario: ['matchScenario', bool], match_character_personality: ['matchCharacterPersonality', bool],
    match_character_depth_prompt: ['matchCharacterDepthPrompt', bool], match_creator_notes: ['matchCreatorNotes', bool],
    outlet_name: ['outletName', text], vectorized: ['vectorized', bool], ignore_budget: ['ignoreBudget', bool],
} as const;
const options = Object.entries(fields).map(([field, [local, read]]) => ({ field, local, read }));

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

// 酒馆编辑关键词时会同步修改 originalData。仅给按字面匹配的原生条目留校验值，
// 区分主次关键词和分词边界，不把已删除的旧词再存一份。
function literalKeyHash(keys: string[], secondary: string[]) {
    const text = JSON.stringify([keys, secondary]);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return hash >>> 0;
}

type NativeEntry = { characterFilter?: unknown[]; pmxLiteralKeyHash?: number };
export function prepareNativeEntries(native: Record<string, NativeEntry>, source: Book['entries']) {
    for (const entry of Object.values(native)) entry.characterFilter ??= [];
    for (const entry of source) {
        const target = native[entry.id];
        if (target && entry.use_regex === false) target.pmxLiteralKeyHash = literalKeyHash(entry.keys, entry.secondary_keys);
    }
}

function sameOptions(old: Row, current: Row) {
    for (const field in current) {
        if (current[field] !== old[field] && Object.hasOwn(fields, field)) return false;
    }
    // 排序只改显示序号，不以缺少 display_index 推断是否换了条目。
    for (const field in old) {
        if (field !== 'display_index' && current[field] === undefined && Object.hasOwn(fields, field)) return false;
    }
    return true;
}

function sameEntry(old: Row, current: Row, keys: string[], secondary: string[]) {
    // 1.20.1 的原生模板带 addMemo，转换自卡片的条目还必带 extensions。
    if (Object.hasOwn(current, 'addMemo') && !Object.hasOwn(current, 'extensions')) return false;
    // 原生编辑器按 uid 同步和删除副本。旧书只有 id，跨书移动和复制可能复用已删编号。
    if (old.uid !== undefined) return old.uid === current.uid;
    if (old.content !== current.content || label(old.comment) !== label(current.comment)) return false;
    if (typeof old.enabled === 'boolean' && old.enabled === current.disable) return false;
    if (typeof old.constant === 'boolean' && typeof current.constant === 'boolean' && old.constant !== current.constant) return false;
    if (typeof old.selective === 'boolean' && typeof current.selective === 'boolean' && old.selective !== current.selective) return false;
    if (typeof old.insertion_order === 'number' && typeof current.order === 'number' && old.insertion_order !== current.order) return false;
    // 导入副本保留在 extensions，原生编辑另写顶层。复制另一条时，原有字段也可能消失。
    if (current.extensions != null && !sameOptions(row(old.extensions), row(current.extensions))) return false;
    return sameWords(old.keys, keys) && sameWords(old.secondary_keys, secondary);
}

function originalEntries(original: Row, live: Row) {
    const rows = original.entries;
    if (!Array.isArray(rows) || rows.length > 5000) return;
    // 新书由 uid 追踪，不需要再按显示序号推断是否复制。
    const repeated = new Set<number>();
    if (rows.some(item => row(item).uid === undefined)) {
        const seen = new Set<number>();
        // 新增的副本没有历史资料，不能靠它重复的序号否定仍在的原件。
        for (const previous of rows) {
            const id = row(previous).id;
            if (!natural(id)) continue;
            const display = row(live[id]).displayIndex;
            if (!natural(display)) continue;
            if (seen.has(display)) repeated.add(display);
            seen.add(display);
        }
    }
    const metadata = new Map<number, Row | undefined>();
    for (let i = 0; i < rows.length; i++) {
        const old = row(rows[i]);
        if (!natural(old.id)) continue;
        const display = repeated.size ? row(live[old.id]).displayIndex : undefined;
        const copied = old.uid === undefined && natural(display) && repeated.has(display) &&
            display !== (row(old.extensions).display_index ?? i);
        // 同一个编号有多份副本时，无法确认哪一份属于现在的条目。
        metadata.set(old.id, copied || metadata.has(old.id) ? undefined : old);
    }
    return metadata;
}

function normalizeEntry(e: Row, id: number, native: boolean, original?: Row) {
    if (typeof e.content !== 'string') throw new Error('badBook');
    const source = native ? e : e.extensions == null ? null : row(e.extensions);
    const extensions: Record<string, string | number | boolean> = {};
    if (source) {
        for (const { field, local, read } of options) {
            const value = source[native ? local : field];
            if (value == null) continue;
            const v = read(value);
            if (v !== undefined) extensions[field] = v;
        }
    }
    if (typeof e.case_sensitive === 'boolean') extensions.case_sensitive ??= e.case_sensitive;
    if (natural(e.selectiveLogic) && e.selectiveLogic <= 3) extensions.selectiveLogic ??= e.selectiveLogic;
    // 原生新建条目默认在前。内嵌书未指定位置时，convertCharacterBook 放在角色定义之后。
    const after = extensions.position !== undefined ? extensions.position !== 0 : !native && e.position !== 'before_char';
    const keys = words(native ? e.key ?? e.keys : e.keys ?? e.key);
    const secondary_keys = words(native ? e.keysecondary ?? e.secondary_keys : e.secondary_keys ?? e.keysecondary);
    // 酒馆没有单独的条目名、priority 和正则开关控件。旧正则开关只适用于原来的两组关键词。
    const previous = original && sameEntry(original, e, keys, secondary_keys) ? original : undefined;
    const name = label(Object.hasOwn(e, 'name') ? e.name : previous?.name);
    const priority = Object.hasOwn(e, 'priority') ? e.priority : previous?.priority;
    // 没有 uid 的旧副本已由 sameEntry 核对过两组关键词。
    const keepLiteral = previous?.use_regex === false &&
        (previous.uid === undefined || sameWords(previous.keys, keys) && sameWords(previous.secondary_keys, secondary_keys)) &&
        (e.pmxLiteralKeyHash === undefined || e.pmxLiteralKeyHash === literalKeyHash(keys, secondary_keys));
    const regex = typeof e.use_regex === 'boolean' ? e.use_regex : native ? !keepLiteral : undefined;
    return {
        id, keys, secondary_keys,
        ...(name ? { name } : undefined),
        ...(typeof priority === 'number' && Number.isFinite(priority) ? { priority } : undefined),
        comment: label(Object.hasOwn(e, 'comment') ? e.comment : e.name), content: e.content, constant: e.constant === true,
        // 混合格式可能同时提供两个方向相反的开关，任意明确的关闭都要优先。
        enabled: flag(e.enabled, true) && !flag(e.disable, false),
        selective: typeof e.selective === 'boolean' ? e.selective : native,
        insertion_order: numberOr(native ? e.order : e.insertion_order, 100),
        position: after ? 'after_char' : 'before_char',
        ...(typeof extensions.case_sensitive === 'boolean' ? { case_sensitive: extensions.case_sensitive } : undefined),
        ...(regex !== undefined ? { use_regex: regex } : undefined),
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
    const metadata = originalEntries(original, row(raw.entries));
    // 酒馆按数字 UID 存储条目。保持有效 ID，重复或非数字的 ID 另行分配，避免后一个覆盖前一个。
    const seen = new Set<number>();
    let free = 0;
    const entries = items.map(value => {
        const e = row(value);
        const native = isNativeRow(e, keyed);
        const provided = native ? e.uid ?? e.id : e.id ?? e.uid;
        const id = natural(provided) && !seen.has(provided) ? provided : -1;
        if (id !== -1) seen.add(id);
        return normalizeEntry(e, id, native, native ? metadata?.get(id) : undefined);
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
