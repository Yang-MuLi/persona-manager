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
// 扫描深度和计时按数值生效，命令写入的 "1e1" 也会扫描 10 条。保留小数，避免改变切片和到期轮次。
const commandDecimal = /^\+?(?:\d{1,16}(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function commandNumber(x: unknown) {
    if (typeof x === 'string' && commandDecimal.test(x.trim())) x = Number(x);
    return nonnegative(x);
}
// 1.20.2 的 WorldInfoBuffer.get 用数值比较和 slice 读取命令字符串。
// 负数和 -0 都会在读消息前退出，丢掉它们会让词条意外继承全局深度。
function scanDepth(x: unknown) {
    if (x === 0) return 0;
    if (typeof x !== 'string' || !x.trim()) return nonnegative(x);
    const depth = Number(x);
    return Math.abs(depth) <= Number.MAX_SAFE_INTEGER ? Math.max(0, depth) : undefined;
}
// 酒馆先按真值登记黏性和冷却，再按数字计算到期轮次。命令写的 "0" 会登记，数值框写的 0 不会。
function timedEffect(x: unknown) {
    if (x === 0) return 0;
    // 只认尾数全零的负零写法，避免把负时长（包括转成数值后下溢的负数）也登记为零。
    if (typeof x === 'string' && /^-(?:0{1,16}(?:\.0*)?|\.0+)(?:[eE][+-]?\d+)?$/.test(x.trim())) return '0';
    const value = commandNumber(x);
    return value === 0 && typeof x === 'string' ? '0' : value;
}
// 扫描器与下拉框都按真值判断，命令写入的 "no" 和 "null" 也会开启。布尔 false 仍然关闭。
const commandFlag = (x: unknown) => typeof x === 'string' && /^(true|false|on|off|yes|no|null|0|1)$/i.test(x.trim()) ? true : bool(x);
// Risu 导入器把 activationPercent 同时写进概率值与开关，0 表示跳过抽样。
const probabilityFlag = (x: unknown) => typeof x === 'number' && x >= 0 && x <= 100 ? x !== 0 : bool(x);

// 第三项是酒馆 1.20.1 convertCharacterBook 的默认值，只用于核对旧副本，不写进导出结果。
const fields = {
    position: ['position', integer(7), null], depth: ['depth', nonnegative, 4], role: ['role', commandRole, 0],
    probability: ['probability', bounded(100), 100], useProbability: ['useProbability', probabilityFlag, true],
    scan_depth: ['scanDepth', scanDepth, null], match_whole_words: ['matchWholeWords', commandFlag, null],
    case_sensitive: ['caseSensitive', commandFlag, null], exclude_recursion: ['excludeRecursion', bool, false],
    prevent_recursion: ['preventRecursion', bool, false], delay_until_recursion: ['delayUntilRecursion', recursion, false],
    display_index: ['displayIndex', integer(), null], selectiveLogic: ['selectiveLogic', integer(3), 0],
    group: ['group', text, ''], group_weight: ['groupWeight', bounded(10000), 100], group_override: ['groupOverride', bool, false],
    use_group_scoring: ['useGroupScoring', commandFlag, null], sticky: ['sticky', timedEffect, null],
    cooldown: ['cooldown', timedEffect, null], delay: ['delay', commandNumber, null],
    match_persona_description: ['matchPersonaDescription', bool, false], match_character_description: ['matchCharacterDescription', bool, false],
    match_scenario: ['matchScenario', bool, false], match_character_personality: ['matchCharacterPersonality', bool, false],
    match_character_depth_prompt: ['matchCharacterDepthPrompt', bool, false], match_creator_notes: ['matchCreatorNotes', bool, false],
    outlet_name: ['outletName', text, ''], vectorized: ['vectorized', bool, false], ignore_budget: ['ignoreBudget', bool, false],
} as const;
const options = Object.entries(fields).map(([field, [local, read, fallback]]) => ({ field, local, read, fallback }));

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

// 触发类型是多选框。编辑器可能按选项顺序重排，扫描器只检查是否包含当前类型。
function sameTriggers(a: unknown, b: unknown) {
    if (a === b) return true;
    const left = Array.isArray(a) ? a : [], right = Array.isArray(b) ? b : [];
    if (!left.length || !right.length) return left.length === right.length;
    const selected = new Set(left);
    return selected.size === new Set(right).size && right.every(value => selected.has(value));
}

function sameOptions(old: Row, current: Row, expanded: boolean) {
    const original = row(old.extensions);
    const mirror = current.extensions == null ? null : row(current.extensions);
    // 本地自动化、触发类型和角色筛选只用于排除不同来源，不能把它们放进可分享的字段表。
    const automation = original.automation_id ?? '';
    if (mirror && ((mirror.automation_id ?? '') !== automation || !sameTriggers(original.triggers, mirror.triggers))) return false;
    if (current.automationId != null && current.automationId !== automation) return false;
    if (current.triggers != null && !sameTriggers(original.triggers, current.triggers)) return false;
    // convertCharacterBook 不导入角色筛选，旧版的 names/tags 也会被酒馆迁移成数组。
    const filter = current.characterFilter;
    const { names, tags } = row(filter);
    if ((Array.isArray(filter) && filter.length) || (Array.isArray(names) && names.length) ||
        (Array.isArray(tags) && tags.length)) return false;
    const position = original.position ?? (old.position === 'before_char' ? 0 : 1);
    for (const { field, local, read, fallback } of options) {
        if (local === 'displayIndex') continue;
        // 移入的条目可能带着另一份扩展。即使扩展相同，编辑器实际使用的顶层值仍可能不同。
        if (mirror && mirror[field] !== original[field]) return false;
        const value = current[local];
        if (value === undefined) continue; // 旧版精简书可能仅保留嵌套设置。
        const expected = local === 'position' ? position : original[field] ?? fallback;
        if (value === expected) continue;
        if (local === 'useProbability' && expanded) continue;
        // 非深度位置打开编辑器后 role 会变成 null，空计时框也可能写成数值 0。
        if (local === 'role' && value === null && (position !== 4 || expected === 0)) continue;
        if ((local === 'sticky' || local === 'cooldown' || local === 'delay') && (value ?? 0) === (expected ?? 0)) continue;
        if (local === 'delayUntilRecursion' && recursion(value) !== undefined && recursion(expected) !== undefined &&
            Number(value) === Number(expected)) continue;
        const actual = read(value);
        if (actual === undefined || actual !== read(expected)) return false;
    }
    return true;
}

function sameEntry(old: Row, current: Row, keys: string[], secondary: string[]) {
    // 1.20.1 的原生模板带 addMemo，转换自卡片的条目还必带 extensions。
    if (Object.hasOwn(current, 'addMemo') && !Object.hasOwn(current, 'extensions')) return false;
    // 原生编辑器按 uid 同步和删除副本。旧书只有 id，跨书移动和复制可能复用已删编号。
    if (old.uid !== undefined) return old.uid === current.uid;
    if (old.content !== current.content || label(old.comment) !== label(current.comment)) return false;
    // 1.20.1 转换时三个缺省开关均为假。展开编辑器后会强制打开选择性和概率，并给空计时框填零。
    const expanded = current.selective === true && current.useProbability === true && current.addMemo === true &&
        current.sticky != null && current.cooldown != null && current.delay != null &&
        (current.position === 4 || current.role === null);
    if (typeof current.disable === 'boolean' && current.disable !== !old.enabled) return false;
    if (typeof current.constant === 'boolean' && current.constant !== !!old.constant) return false;
    if (typeof current.selective === 'boolean' && current.selective !== !!old.selective && !expanded) return false;
    // 旧卡没有顺序时，原生模板填 100，空数值框写 0。精简旧书可能完全省略当前值。
    if (typeof current.order === 'number' && current.order !== old.insertion_order &&
        !(typeof old.insertion_order === 'string' && current.order === Number(old.insertion_order)) &&
        !(old.insertion_order == null && (current.order === 100 || current.order === 0))) return false;
    return sameWords(old.keys, keys) && sameWords(old.secondary_keys, secondary) && sameOptions(old, current, expanded);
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

// 酒馆和管理器导出的角色书都有标准关键词数组和插入位置。残缺的外来选项仍按原规则过滤负值。
function hasCardScanFields(e: Row) {
    return (e.position === 'before_char' || e.position === 'after_char') &&
        Array.isArray(e.keys) && e.keys.every(word => typeof word === 'string');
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
            else if (typeof value === 'number' && value < 0 && value >= -Number.MAX_SAFE_INTEGER) {
                // 负扫描深度会立即停扫，省略则继承全局深度。负递归等级仍要等到递归，并按数值排序。
                if ((field === 'scan_depth' || field === 'delay_until_recursion') && (native || hasCardScanFields(e))) {
                    extensions[field] = field === 'scan_depth' ? 0 : value;
                }
                // 原生编辑器允许负注入深度。卡片往返都要保留它，改成 0 或默认 4 都会插入正文。
                if (field === 'depth' && source.position === 4) extensions.depth = value;
            }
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
