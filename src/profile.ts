import { normalizeBook, orientBook, type Book } from './lore.js';

export const imageLimit = 32 * 1024 * 1024;
export const notesLimit = 256000;
export const tagsLimit = 128;
export const tagLimit = 100;

// 常规中英文直接用长度。遇到代理对再按码点走，长注释也不用拆成字符数组。
export function characterCount(text: string) {
    const first = text.search(/[\ud800-\udbff]/);
    if (first < 0) return text.length;
    let count = first;
    for (let i = first; i < text.length; count++) i += text.codePointAt(i)! > 0xffff ? 2 : 1;
    return count;
}

/** Values stored for a local persona. No chat, account or server identifiers. */
export type Profile = {
    name: string;
    title: string;
    notes?: string;
    tags?: string[];
    body: string;
    position: number;
    depth: number;
    role: number;
};

export type BackupFrame = { width: number; height: number; crop: { x: number; y: number; size: number } };

export type Extract = {
    backupFrame?: BackupFrame;
    profile: Profile;
    personality: string;
    personalitySkipped?: boolean;
    sameAfterSwap?: boolean;
    extrasLimited?: boolean;
    legacyExtras?: boolean;
    format: 'V1' | 'V2' | 'V3';
    fromManager: boolean;
    book?: Book;
    brokenBook: boolean;
};

export const emptyProfile = (): Profile => ({
    name: '', title: '', body: '', position: 0, depth: 2, role: 0,
});

const isRecord = (x: unknown): x is Record<string, unknown> =>
    x !== null && typeof x === 'object' && !Array.isArray(x);
const record = (x: unknown) => isRecord(x) ? x : {};
const str = (x: unknown): string => typeof x === 'string' ? x : '';
const valid = (x: unknown, options: number[], fallback: number): number =>
    typeof x === 'number' && options.includes(x) ? x : fallback;

// 常见汉字和可打印 ASCII 在 NFC 下不变。其它文字保留完整折叠过程，显示仍用第一个拼写。
const basicTag = /^[\x20-\x7e\u3400-\u9fff]+$/;
function foldedTag(normalized: string) {
    const folded = normalized.toLowerCase().toUpperCase();
    return folded === normalized ? normalized : folded.normalize('NFC');
}
export function tagKey(value: string) {
    const text = value.trim();
    return basicTag.test(text) ? text.toUpperCase() : foldedTag(text.normalize('NFC'));
}

type Extras = { notes?: string; tags?: string[]; limited?: boolean };
// 保留文字和表情中用到的连字符，拒绝控制符、换行、不可见方向标记和孤立代理项。
const invalidTag = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/u;
const visibleTag = /[^\p{Default_Ignorable_Code_Point}\s]/u;

export function cardExtras(notes: unknown, tags: unknown) {
    return parseExtras(notes, tags);
}

// 只在同一次读卡册时共用已验证的标签。每张卡的排序、去重、原始大小写和条数限制仍各自计算。
export function libraryExtras() {
    let cache: TagCache | undefined = { keys: new Map(), hits: 0 };
    return (notes: unknown, tags: unknown) => {
        // 前几百个标签几乎都不重复时，后面的卡直接校验，省下查表和散列长字符串的成本。
        if (cache && cache.keys.size === cacheLimit && cache.hits < tagsLimit) cache = undefined;
        return parseExtras(notes, tags, cache);
    };
}

type TagCache = { keys: Map<string, string>; hits: number };
const cacheLimit = 4 * tagsLimit;
function parseExtras(notes: unknown, tags: unknown, cache?: TagCache): Extras {
    const result: Extras = {};
    if (notes != null) {
        if (typeof notes !== 'string' || notes.length > notesLimit) result.limited = true;
        else if (notes.trim()) result.notes = notes;
    }
    if (tags == null || (Array.isArray(tags) && !tags.length)) return result;
    const seen = new Set<string>();
    const add = (value: unknown) => {
        if (typeof value !== 'string') { result.limited = true; return; }
        let name = value;
        let key = cache && value.length <= 2 * tagLimit ? cache.keys.get(value) : undefined;
        if (key === undefined) {
            const text = value.trim();
            // 检查原字符串，避免 trim 把两端的控制符也悄悄吃掉。长度给尚未组合的重音留足空间。
            if (text.length > 4 * tagLimit) { result.limited = true; return; }
            // 纯可打印 ASCII 和常见汉字没有控制符。trim 去掉的字符仍要按原文检查。
            const basic = basicTag.test(text);
            if ((!basic || text !== value) && invalidTag.test(value)) { result.limited = true; return; }
            if (!text) return;
            if (!basic && !visibleTag.test(text)) { result.limited = true; return; }
            name = basic ? text : text.normalize('NFC');
            if (name.length > tagLimit && (basic || characterCount(name) > tagLimit)) { result.limited = true; return; }
            key = basic ? name.toUpperCase() : foldedTag(name);
            if (cache && cache.keys.size < cacheLimit && name === value) cache.keys.set(name, key);
        } else cache!.hits++;
        if (seen.has(key)) return;
        if (seen.size >= tagsLimit) { result.limited = true; return false; }
        seen.add(key);
        (result.tags ??= []).push(name);
    };
    if (Array.isArray(tags)) {
        // 数组中的逗号属于标签本身。
        for (const tag of tags) if (add(tag) === false) break;
    } else if (typeof tags === 'string') {
        // 旧卡的整段标签沿用手动录入的分隔符。逐项取值，避免按分隔符数量分配数组。
        const separators = /[,，\r\n]+/g;
        for (let start = 0; start < tags.length;) {
            const next = separators.exec(tags);
            if (!next) { add(tags.slice(start)); break; }
            if (next.index > start && add(tags.slice(start, next.index)) === false) break;
            start = separators.lastIndex;
        }
    } else result.limited = true;
    return result;
}

export function placement(position: unknown, depth: unknown, role: unknown) {
    return {
        position: valid(position, [0, 1, 2, 3, 4, 9], 0),
        depth: typeof depth === 'number' && Number.isInteger(depth) && depth >= 0 && depth <= 9999 ? depth : 2,
        role: valid(role, [0, 1, 2], 0),
    };
}

// 酒馆允许宏名两侧有空白。只对调姓名宏，保留原排版，不执行宏。
export const turn = (s: string): string => !s.includes('{{') ? s : s.replace(/\{\{(\s*)(char|user)(\s*)\}\}/gi,
    (_, left: string, role: string, right: string) => '{{' + left + (role.toLowerCase() === 'char' ? 'user' : 'char') + right + '}}');
// 酒馆也解析旧式参与者标记。提示用户检查，仍只对调上面的双大括号姓名宏。
export const hasOtherMacros = (s: string): boolean =>
    /\{\{(?!\s*(?:char|user)\s*\}\})|<(?:user|bot|char|group|charifnotgroup)>/i.test(s);

// 只从角色卡白名单字段取值，不能把 data 或 extensions 整体合并进用户设置。
// 私人备份的取景信息只含原图尺寸、选框坐标和边长。外部卡不能提供文件地址、原件标识或裁剪脚本。
function frameOf(value: unknown): BackupFrame | undefined {
    const { width, height, crop } = record(value);
    const { x, y, size } = record(crop);
    const integer = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
    if (!integer(width) || !integer(height) || !integer(x) || !integer(y) || !integer(size) ||
        width < 1 || height < 1 || width > 12288 || height > 12288 || width * height > 20_000_000 ||
        x < 0 || y < 0 || size < 1 || x + size > width || y + size > height) return;
    return { width, height, crop: { x, y, size } };
}

// 仅比较时模拟文本框的换行规则。原文的空白、换行编码和非姓名宏都要保留。
function comparisonText(value: string) {
    return value.trim().replace(/\r\n?/g, '\n');
}

export function extract(input: unknown): Extract {
    const envelope = record(input);
    const declared = envelope.spec === 'chara_card_v2' || envelope.spec === 'chara_card_v3';
    // 已声明版本的卡不能在 data 损坏时作为 V1 重新读出整份旧镜像。
    if (declared && !isRecord(envelope.data)) throw new Error('badText');
    const data = record(envelope.data);
    // 有些兼容卡仅把姓名留在顶层。其余旧镜像可能含有已经撤回的正文或分享信息。
    const hasName = Object.hasOwn(data, 'name');
    const nested = declared || hasName || Object.hasOwn(data, 'description');
    const source = nested ? data : envelope;
    const name = str(hasName ? data.name : envelope.name).trim();
    if (!name) throw new Error('noName');
    const format = !nested ? 'V1' : envelope.spec === 'chara_card_v3' ? 'V3' : 'V2';
    const meta = record(record(source.extensions).personaManager);
    const ours = meta.version === 1;
    const frame = ours && nested ? frameOf(meta.backupFrame) : undefined;
    const body = str(source.description);
    const personality = str(source.personality);
    const title = ours ? str(meta.caption) : '';
    // 只有内层身份明确且外层没有姓名冲突时，才兼容留在旧字段里的注释和标签。
    const conflict = Object.hasOwn(envelope, 'name') && str(envelope.name).trim() !== name;
    const legacy = nested && (!hasName || conflict) ? {} : envelope;
    const legacyNotes = legacy.creatorcomment ?? legacy.creator_notes;
    const innerNotes = source.creator_notes ?? source.creatorcomment;
    const notes = nested ? innerNotes ?? legacyNotes : legacyNotes;
    const { limited, ...extras } = cardExtras(notes, source.tags ?? legacy.tags);
    // 缺字段的旧卡照常兼容。只有显式 null 使外层资料重新出现时，才在预览里提醒核对。
    const legacyExtras = nested && (
        (extras.notes && innerNotes == null && (source.creator_notes === null || source.creatorcomment === null)) ||
        (extras.tags && source.tags === null));
    if (name.length > 160) throw new Error('longName');
    if (title.length > 300 || body.length > 256000) {
        throw new Error('tooMuchText');
    }
    const personalityText = personality.length <= 256000 ? comparisonText(personality) : '';
    const descriptionText = personalityText ? comparisonText(body) : '';
    const distinct = personalityText !== descriptionText;
    // 对调姓名宏会统一宏名大小写。取消对调后若两段仍有区别，允许用户照原文合并。
    const sameAfterSwap = distinct && personalityText.length === descriptionText.length &&
        personalityText.includes('{{') && descriptionText.includes('{{') && turn(personalityText) === turn(descriptionText);
    let book: Book | undefined;
    let brokenBook = false;
    if (source.character_book != null) {
        try { book = normalizeBook(source.character_book, name); }
        catch { brokenBook = true; }
    }
    return {
        profile: { name, body, title, ...extras, ...placement(ours ? meta.position : 0, ours ? meta.depth : 2, ours ? meta.role : 0) },
        ...(limited ? { extrasLimited: true } : {}),
        ...(legacyExtras ? { legacyExtras: true } : {}),
        personality: distinct ? personality : '',
        ...(sameAfterSwap ? { sameAfterSwap: true } : {}),
        ...(personality.length > 256000 ? { personalitySkipped: true } : {}),
        format,
        fromManager: ours,
        ...(frame ? { backupFrame: frame } : {}),
        brokenBook,
        ...(book ? { book } : {}),
    };
}

export function selectText(card: Extract, includePersonality: boolean, swap: boolean): string {
    const body = card.profile.body;
    const value = includePersonality && !(swap && card.sameAfterSwap) && card.personality.trim()
        ? (body.trim() ? body + '\n\n' : '') + card.personality : body;
    if (value.length > 256000) throw new Error('tooMuchText');
    return swap ? turn(value) : value;
}

// Worker 只把即将连续使用的书预先转成角色视角。用弱引用识别这一份私有对象，
// 普通书、再次读取的同名书和从 PNG 取回的书仍按原规则逐次转换。
const prepared = new WeakSet<Book>();
export function prepareBackupBook(book: Book): Book {
    const result = orientBook(book, turn);
    prepared.add(result);
    return result;
}

export function forCharacter(person: Profile, book?: Book, frame?: BackupFrame) {
    const name = person.name.trim();
    if (!name) throw new Error('noName');
    if (name.length > 160) throw new Error('longName');
    if (person.title.length > 300 || person.body.length > 256000) {
        throw new Error('tooMuchText');
    }
    // 注释和标签没有扮演视角，保留原有占位符，也不进入人设正文。
    const { notes, tags } = cardExtras(person.notes, person.tags);
    // 人设正文只存一次。标准 V2 读取器能直接使用，往返时通过对调占位符恢复用户视角。
    return {
        spec: 'chara_card_v2', spec_version: '2.0',
        data: {
            name, description: turn(person.body), personality: '', scenario: '', first_mes: '',
            mes_example: '', creator_notes: notes ?? '', system_prompt: '', post_history_instructions: '',
            alternate_greetings: [], tags: tags ?? [], creator: '', character_version: '',
            ...(book ? { character_book: prepared.has(book) ? book : orientBook(book, turn) } : {}),
            extensions: { personaManager: {
                version: 1, caption: person.title,
                ...(frame ? { backupFrame: frameOf(frame) } : {}),
                ...placement(person.position, person.depth, person.role),
            } },
        },
    };
}

const reservedName = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)\d) *(?:\.|$)/i;
// 酒馆从卡内姓名重新生成文件名。预警与下载共用字节余量，给 .png、重名编号和临时文件后缀留空间。
const fileStemBytes = 228;
export function mayRenameCharacter(name: string) {
    return /[<>:"/\\|?*\x00-\x1f\x80-\x9f]|[. ]$/.test(name) || reservedName.test(name) ||
        (name.length * 3 > fileStemBytes && new TextEncoder().encode(name).length > fileStemBytes);
}

export function fileLabel(name: string): string {
    const clean = name.normalize('NFC').replace(/[\x00-\x1F\x7f-\x9f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, '-')
        .replace(/[\ud800-\udfff]/gu, '').replace(/^[.\s]+/u, '');
    // Linux 按字节限制文件名。给扩展名、Windows 保留名和浏览器的重名后缀留余量。
    const utf8 = new TextEncoder();
    let stem = '', bytes = 0;
    for (const char of clean) {
        bytes += utf8.encode(char).length;
        if (bytes > fileStemBytes || stem.length + char.length > 90) break;
        stem += char;
    }
    // 点号间的全角空格、不换行空格也要一起去掉，避免给 ZIP 留下纯空白文件名。
    const s = stem.replace(/[.\s]+$/u, '') || 'Persona Manager';
    return (reservedName.test(s.normalize('NFKC')) ? '_' : '') + s + '.png';
}
