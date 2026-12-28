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
    extrasLimited?: boolean;
    format: 'V1' | 'V2' | 'V3';
    fromManager: boolean;
    book?: Book;
    brokenBook: boolean;
};

export const emptyProfile = (): Profile => ({
    name: '', title: '', body: '', position: 0, depth: 2, role: 0,
});

const record = (x: unknown): Record<string, unknown> =>
    x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
const str = (x: unknown): string => typeof x === 'string' ? x : '';
const valid = (x: unknown, options: number[], fallback: number): number =>
    typeof x === 'number' && options.includes(x) ? x : fallback;

// 常见汉字和可打印 ASCII 在 NFC 下不变。其它文字保留完整折叠过程，显示仍用第一个拼写。
const basicTag = /^[\x20-\x7e\u3400-\u9fff]+$/;
const foldedTag = (normalized: string) => normalized.toLowerCase().toUpperCase().normalize('NFC');
export function tagKey(value: string) {
    const text = value.trim();
    return basicTag.test(text) ? text.toUpperCase() : foldedTag(text.normalize('NFC'));
}

type Extras = { notes?: string; tags?: string[]; limited?: boolean };
// 保留文字和表情中用到的连字符，拒绝控制符、换行、不可见方向标记和孤立代理项。
const invalidTag = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/u;
const visibleTag = /[^\p{Default_Ignorable_Code_Point}\s]/u;

export function cardExtras(notes: unknown, tags: unknown): Extras {
    const result: Extras = {};
    if (notes != null) {
        if (typeof notes !== 'string' || notes.length > notesLimit) result.limited = true;
        else if (notes.trim()) result.notes = notes;
    }
    if (tags == null || (Array.isArray(tags) && !tags.length)) return result;
    const seen = new Set<string>();
    const add = (value: unknown) => {
        if (typeof value !== 'string') { result.limited = true; return; }
        const text = value.trim();
        // 检查原字符串，避免 trim 把两端的控制符也悄悄吃掉。长度给尚未组合的重音留足空间。
        if (text.length > 4 * tagLimit || invalidTag.test(value)) { result.limited = true; return; }
        if (!text) return;
        if (!visibleTag.test(text)) { result.limited = true; return; }
        const basic = basicTag.test(text);
        const name = basic ? text : text.normalize('NFC');
        if (name.length > tagLimit && (basic || characterCount(name) > tagLimit)) { result.limited = true; return; }
        const key = basic ? name.toUpperCase() : foldedTag(name);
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
export const turn = (s: string): string => s.replace(/\{\{(\s*)(char|user)(\s*)\}\}/gi,
    (_, left: string, role: string, right: string) => '{{' + left + (role.toLowerCase() === 'char' ? 'user' : 'char') + right + '}}');
export const hasOtherMacros = (s: string): boolean =>
    /\{\{(?!\s*(?:char|user)\s*\}\})/i.test(s);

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

export function extract(input: unknown): Extract {
    const envelope = record(input);
    const data = record(envelope.data);
    const nested = Object.hasOwn(data, 'name');
    const source = nested ? data : envelope;
    const name = str(source.name).trim();
    if (!name) throw new Error('noName');
    const format = !nested ? 'V1' : envelope.spec === 'chara_card_v3' ? 'V3' : 'V2';
    const meta = record(record(source.extensions).personaManager);
    const ours = meta.version === 1;
    const frame = ours && nested ? frameOf(meta.backupFrame) : undefined;
    const body = str(source.description);
    const personality = str(source.personality);
    const title = ours ? str(meta.caption) : '';
    // 明确留空的新版字段优先，不能从旧版镜像里捡回已删除的注释或标签。
    const legacyNotes = envelope.creatorcomment ?? envelope.creator_notes;
    const notes = nested ? source.creator_notes ?? source.creatorcomment ?? legacyNotes : legacyNotes;
    const { limited, ...extras } = cardExtras(notes, source.tags ?? envelope.tags);
    if (name.length > 160) throw new Error('longName');
    if (title.length > 300 || body.length > 256000) {
        throw new Error('tooMuchText');
    }
    let book: Book | undefined;
    let brokenBook = false;
    if (source.character_book != null) {
        try { book = normalizeBook(source.character_book, name); }
        catch { brokenBook = true; }
    }
    return {
        profile: { name, body, title, ...extras, ...placement(ours ? meta.position : 0, ours ? meta.depth : 2, ours ? meta.role : 0) },
        ...(limited ? { extrasLimited: true } : {}),
        personality: personality.length > 256000 || personality.trim() === body.trim() ? '' : personality,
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
    const value = includePersonality && card.personality.trim()
        ? (body.trim() ? body + '\n\n' : '') + card.personality : body;
    if (value.length > 256000) throw new Error('tooMuchText');
    return swap ? turn(value) : value;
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
            ...(book ? { character_book: orientBook(book, turn) } : {}),
            extensions: { personaManager: {
                version: 1, caption: person.title,
                ...(frame ? { backupFrame: frameOf(frame) } : {}),
                ...placement(person.position, person.depth, person.role),
            } },
        },
    };
}

export function fileLabel(name: string): string {
    const clean = name.normalize('NFC').replace(/[\x00-\x1F\x7f-\x9f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, '-')
        .replace(/[\ud800-\udfff]/gu, '').replace(/^[.\s]+/u, '');
    // Linux 按字节限制文件名。给扩展名、Windows 保留名和浏览器的重名后缀留余量。
    const utf8 = new TextEncoder();
    let stem = '', bytes = 0;
    for (const char of clean) {
        bytes += utf8.encode(char).length;
        if (bytes > 228 || stem.length + char.length > 90) break;
        stem += char;
    }
    // 点号间的全角空格、不换行空格也要一起去掉，避免给 ZIP 留下纯空白文件名。
    const s = stem.replace(/[.\s]+$/u, '') || 'Persona Manager';
    return (/^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)\d) *(?:\.|$)/i.test(s.normalize('NFKC')) ? '_' : '') + s + '.png';
}
