import { normalizeBook, uniqueBook, type Book } from './lore.js';
import { cardExtras, imageLimit, placement, type Profile } from './profile.js';
import { dataUrl } from './jobs.js';
import type { Artwork } from './art.js';

type Command = { callback(args: Record<string,string>, value?: string): string | Promise<string> };
type Details = { description?: string; title?: string; position?: number; depth?: number; role?: number; lorebook?: string;
    connections?: { type: 'character' | 'group'; id: string }[] };
type CardInfo = Pick<Profile, 'notes' | 'tags'>;
type Prefs = {
    language?: 'zh' | 'en' | 'auto'; favorites?: string[]; grid?: boolean; perPage?: number;
    illustrations?: Record<string, Artwork>;
    cardInfo?: Record<string, CardInfo>;
};
export type Lock = 'chat' | 'character' | 'default';
type Context = {
    accountStorage?: { getItem(name: string): string | null };
    getRequestHeaders(): Record<string,string>;
    powerUserSettings: { personas: Record<string,string>; persona_descriptions: Record<string,Details>;
        default_persona?: string | null; persona_sort_order?: string };
    chatMetadata?: { persona?: string };
    getCurrentChatId(): string | undefined;
    characters: { avatar?: string; name?: string }[];
    characterCards?: { import(files: File[]): Promise<string[]> };
    groups: { id?: string; name?: string }[];
    characterId?: number | null;
    groupId?: string | null;
    getTokenCountAsync(text: string): Promise<number>;
    extensionSettings: { personaManager?: Prefs };
    getCurrentLocale(): string;
    saveSettingsDebounced(): void;
    eventTypes: Record<string, string>;
    eventSource: { on(event: string, callback: (name?: string) => void): void; removeListener(event: string, callback: (name?: string) => void): void;
        emit(event: string, ...args: unknown[]): Promise<void> };
    SlashCommandParser: { commands: Record<string, Command> };
    getWorldInfoNames(): string[];
    updateWorldInfoList(): Promise<void>;
    loadWorldInfo(name: string): Promise<unknown>;
    convertCharacterBook(book: Book): { entries: Record<string, { characterFilter?: unknown[] }> };
};
type Search = {
    readonly version?: string;
    readonly config?: { ignoreDiacritics?: boolean };
    new<T>(items: T[], prefs: Record<string,unknown>): { search(query: string): { item: T; score: number }[] };
};
declare global { interface Window { SillyTavern: { getContext(): Context; libs?: { Fuse?: Search } } } }
export const api = () => window.SillyTavern.getContext();

export const preferences = (): Prefs => api().extensionSettings?.personaManager ?? {};
export function favoriteIds(): string[] {
    const ids = preferences().favorites;
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
}
export function forgetFavorite(id: string) {
    const ids = favoriteIds();
    if (ids.includes(id)) remember({ favorites: ids.filter(other => other !== id) });
}

function writableHost() {
    const host = api();
    if (!host.extensionSettings || typeof host.saveSettingsDebounced !== 'function') throw new Error('hostVersion');
    return host;
}
export function remember(patch: Omit<Prefs, 'language'>) {
    const host = writableHost();
    host.extensionSettings.personaManager = { ...host.extensionSettings.personaManager, ...patch };
    host.saveSettingsDebounced();
}

// 卡片附注只跟随头像 ID。读取时复制标签，避免草稿或副本直接改到已保存的数组。
function readInfo(id: string, refs: Prefs['cardInfo']) {
    const raw = refs && Object.hasOwn(refs, id) ? refs[id] : undefined;
    if (raw == null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw)) return { limited: true };
    return cardExtras(
        Object.hasOwn(raw, 'notes') ? raw.notes : undefined,
        Object.hasOwn(raw, 'tags') ? raw.tags : undefined,
    );
}

function sameTags(a?: string[], b?: string[]) {
    return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((s, i) => s === b[i]));
}

// 草稿还原和打包结束时用同一份字段清单，避免给人设增加字段后漏掉一条路径。
export function sameProfile(a: Profile, b: Profile) {
    return a.name === b.name && a.title === b.title && a.position === b.position &&
        a.depth === b.depth && a.role === b.role && a.body === b.body &&
        a.notes === b.notes && sameTags(a.tags, b.tags);
}

function writeInfo(id: string, info: CardInfo) {
    const refs = preferences().cardInfo;
    if (info.notes || info.tags?.length) {
        const old = refs && Object.hasOwn(refs, id) ? refs[id] : undefined;
        if (old?.notes === info.notes && sameTags(old?.tags, info.tags)) return;
        remember({ cardInfo: { ...refs, [id]: info } });
    } else if (refs && Object.hasOwn(refs, id)) {
        const next = { ...refs };
        delete next[id];
        remember({ cardInfo: next });
    }
}

export function syncCardInfo(id: string, from?: string) {
    const { limited, ...info } = from && hasItem(from) ? readInfo(from, preferences().cardInfo) : {};
    writeInfo(id, info);
}

export type Item = { id: string; user: Profile; world: string; invalid?: true };
export const hasItem = (id: string) => Object.hasOwn(api().powerUserSettings.personas, id);
const validAvatar = (id: string) => typeof id === 'string' && !!id && id !== '.' && id !== '..' && !/[\\/\x00-\x1f\ud800-\udfff]/u.test(id);
const badName = /[<>\x00-\x1f]/;
const displayText = (v: unknown) => typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';

// 原版 JSON 恢复只检查外层结构。卡册和保存基线共用同一份显示规则，不把容错结果当成用户编辑。
function nativeItem(id: string, rawName: unknown, desc: Details, refs?: Prefs['cardInfo']): Item {
    const name = displayText(rawName);
    const { position, depth, role } = placement(desc.position, desc.depth, desc.role);
    const user: Profile = {
        name, title: displayText(desc.title), body: displayText(desc.description), position, depth, role,
    };
    const item: Item = { id, user, world: typeof desc.lorebook === 'string' ? desc.lorebook : '' };
    const length = name.trim().length;
    if (!validAvatar(id) || typeof rawName !== 'string' || !length || length > 160 || badName.test(name) ||
        typeof desc !== 'object' || Array.isArray(desc) || typeof (desc.title ?? '') !== 'string' ||
        typeof (desc.description ?? '') !== 'string' || typeof (desc.lorebook ?? '') !== 'string' ||
        user.title.length > 300 || user.body.length > 256000 ||
        (desc.position != null && desc.position !== position) || (desc.depth != null && desc.depth !== depth) ||
        (desc.role != null && desc.role !== role)) item.invalid = true;
    if (refs) {
        const extra = readInfo(id, refs);
        if (extra.limited) item.invalid = true;
        if (extra.notes) user.notes = extra.notes;
        if (extra.tags) user.tags = extra.tags;
    }
    return item;
}

// 卡册每次从酒馆刷新都得到新数组。未保存的草稿有自己的副本，不会改动这份索引。
const nameKey = (name: string) => name.trim().normalize('NFC').toLocaleLowerCase();
const nameIndexes = new WeakMap<Item[], { numbers: Map<string, string>; names: Map<string, string | number> }>();
function nameIndex(items: Item[]) {
    const previous = nameIndexes.get(items);
    if (previous) return previous;
    const names = new Map<string, string | number>();
    const numbers = new Map<string, string>();
    for (const { id, user } of items) {
        const name = nameKey(user.name);
        const first = names.get(name);
        // 大多数姓名只出现一次。遇见第二张才补上原件编号，此后只记下数量。
        if (first === undefined) { names.set(name, id); continue; }
        if (typeof first === 'string') numbers.set(first, '#1');
        const count = typeof first === 'number' ? first + 1 : 2;
        names.set(name, count);
        numbers.set(id, '#' + count);
    }
    const index = { numbers, names };
    nameIndexes.set(items, index);
    return index;
}
export function sameNameNumbers(items: Item[]) {
    return nameIndex(items).numbers;
}
export function hasSameName(items: Item[], value: string) {
    const name = nameKey(value);
    return !!name && nameIndex(items).names.has(name);
}

export function getItem(id: string, ctx = api()): Item | undefined {
    const { powerUserSettings: host, extensionSettings } = ctx;
    if (!Object.hasOwn(host.personas ?? {}, id)) return;
    return nativeItem(id, host.personas[id], host.persona_descriptions[id] ?? {}, extensionSettings?.personaManager?.cardInfo);
}

export function list(): Item[] {
    const { powerUserSettings: host, extensionSettings } = api();
    const refs = extensionSettings?.personaManager?.cardInfo;
    return Object.keys(host.personas ?? {}).map(id => nativeItem(id, host.personas[id], host.persona_descriptions[id] ?? {}, refs));
}
export function portrait(id: string, small = false): string {
    if (!validAvatar(id)) return '/img/user-default.png';
    return (small ? '/thumbnail?type=persona&file=' : '/User%20Avatars/') + encodeURIComponent(id);
}
export async function loadPortrait(id: string, signal: AbortSignal): Promise<Blob> {
    if (!hasItem(id)) throw new Error('missing');
    return fetchImage(portrait(id), signal, 'photoFail');
}

export async function fetchImage(path: string, signal: AbortSignal, error: 'badPng' | 'photoFail'): Promise<Blob> {
    const r = await fetch(path, { cache: 'no-store', mode: 'same-origin', redirect: 'error', signal });
    const length = Number(r.headers.get('content-length'));
    if (!r.ok || length > imageLimit) {
        void r.body?.cancel().catch(() => {});
        throw new Error(!r.ok ? error : 'tooLarge');
    }
    if (!r.body) throw new Error(error);
    if (length > 0 && !r.headers.has('content-encoding')) return r.blob();
    // 分块传输或内容压缩时，Content-Length 并不能保证解码后的实际大小。
    let received = 0;
    const bounded = r.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            received += chunk.byteLength;
            if (received > imageLimit) throw new Error('tooLarge');
            controller.enqueue(chunk);
        },
    }));
    return new Response(bounded, { headers: { 'Content-Type': r.headers.get('content-type') ?? '' } }).blob();
}

// 参数以普通值传递，描述中的管道、宏和换行不会被当成一串 STscript 运行。
async function invoke(name: 'get' | 'set' | 'update' | 'create' | 'delete' | 'duplicate' | 'lock', args: Record<string,string>, value = '') {
    const command = api().SlashCommandParser?.commands?.['persona-' + name];
    if (!command) throw new Error('hostVersion');
    return command.callback(args, value);
}
export const current = () => invoke('get', { field: 'avatar', return: 'pipe' });
async function verifyTarget(id: string) {
    if (!hasItem(id) || await invoke('get', { persona: id, field: 'avatar', return: 'pipe' }) !== id) throw new Error('missing');
}
export async function activate(id: string) {
    await verifyTarget(id);
    await invoke('set', { mode: 'lookup' }, id);
    if (await current() !== id) throw new Error('switchFail');
}
export async function duplicate(id: string) {
    await verifyTarget(id);
    const prior = new Set(Object.keys(api().powerUserSettings.personas));
    const copy = await invoke('duplicate', { persona: id, select: 'false' });
    if (!copy || prior.has(copy) || !hasItem(copy)) throw new Error('saveFail');
    syncCardInfo(copy, id);
    return copy;
}
export async function remove(id: string) {
    await verifyTarget(id);
    // 保留酒馆自己的二次确认，取消时不删除也不重绘编辑状态。
    const result = await invoke('delete', { persona: id, silent: 'false' });
    if (result !== 'true' || hasItem(id)) return false;
    syncCardInfo(id);
    return true;
}
// 画卡片只需要标记。群聊下 getCurrentChatId 会查找群组，不能每张都调用一次。
export function linkFlags(id: string, ctx: Context) {
    const desc = ctx.powerUserSettings.persona_descriptions[id];
    const bound = Array.isArray(desc?.connections) ? desc.connections : [];
    const avatar = ctx.characterId != null ? ctx.characters?.[ctx.characterId]?.avatar : null;
    return {
        default: ctx.powerUserSettings.default_persona === id,
        chat: ctx.chatMetadata?.persona === id,
        character: bound.some(e => typeof e?.id === 'string' && (ctx.groupId ? e.type === 'group' && e.id === ctx.groupId :
            !!avatar && e.type === 'character' && e.id === avatar)),
    };
}
function linkNames(connections: NonNullable<Details['connections']>, ctx: Context) {
    const bound = connections.filter(e => (e?.type === 'group' || e?.type === 'character') && typeof e.id === 'string' && e.id.trim());
    if (!bound.length) return [];
    if (bound.length < 4) return bound.map(e => (e.type === 'group' ? ctx.groups?.find(g => g.id === e.id) :
        ctx.characters?.find(c => c.avatar === e.id))?.name || e.id);
    const people = new Map<string, string>(), groups = new Map<string, string>();
    if (bound.some(e => e.type === 'character')) {
        for (const c of ctx.characters ?? []) if (c?.avatar && !people.has(c.avatar)) people.set(c.avatar, c.name || c.avatar);
    }
    if (bound.some(e => e.type === 'group')) {
        for (const g of ctx.groups ?? []) if (g?.id && !groups.has(g.id)) groups.set(g.id, g.name || g.id);
    }
    return bound.map(e => (e.type === 'group' ? groups : people).get(e.id) || e.id);
}
export function links(id: string, ctx = api(), details = true) {
    const bound = ctx.powerUserSettings.persona_descriptions[id]?.connections;
    const avatar = ctx.characterId != null ? ctx.characters?.[ctx.characterId]?.avatar : null;
    const flags = linkFlags(id, ctx);
    return {
        flags, hasChat: Boolean(ctx.getCurrentChatId?.()) && !!(ctx.groupId || avatar), hasCharacter: !!(ctx.groupId || avatar),
        temporary: Boolean((ctx.chatMetadata?.persona && !flags.chat) ||
            (!ctx.chatMetadata?.persona && ctx.powerUserSettings.default_persona && !flags.default)),
        names: details && Array.isArray(bound) ? linkNames(bound, ctx) : [],
    };
}
export async function toggleLock(id: string, type: Lock) {
    if (!hasItem(id) || await current() !== id) throw new Error('missing');
    const state = links(id, api(), false);
    if (type === 'character' && !state.hasCharacter || type === 'chat' && !state.hasChat) throw new Error('noChat');
    await invoke('lock', { type }, 'toggle');
    if (linkFlags(id, api())[type] === state.flags[type]) throw new Error('failed');
}
export function setSort(dir: 'asc' | 'desc') {
    const sort = document.querySelector<HTMLSelectElement>('#persona_sort_order');
    if (!sort) throw new Error('hostVersion');
    sort.value = dir;
    sort.dispatchEvent(new Event('input', { bubbles: true }));
}
export const worlds = (): string[] => api().getWorldInfoNames?.() ?? [];
export function stillBound(id: string, name: string) {
    const host = api();
    return Boolean(name && Object.hasOwn(host.powerUserSettings.personas, id) &&
        host.powerUserSettings.persona_descriptions[id]?.lorebook === name && host.getWorldInfoNames().includes(name));
}
export async function readBook(name: string, signal?: AbortSignal): Promise<Book> {
    if (signal?.aborted) throw new Error('cancel');
    const host = api();
    if (!name || !host.getWorldInfoNames?.()?.includes(name)) throw new Error('missingBook');
    const raw = await host.loadWorldInfo(name);
    if (signal?.aborted) throw new Error('cancel');
    const book = normalizeBook(raw, name);
    // 酒馆在文件消失时也会返回成功和空条目。仅在空书时复核磁盘书名，避免误报完整备份。
    if (!book.entries.length && typeof host.getRequestHeaders === 'function' && typeof fetch === 'function') {
        const names = await freshNames(host, signal).catch(() => undefined);
        if (signal?.aborted) throw new Error('cancel');
        if (!names?.includes(name)) throw new Error('missingBook');
    }
    book.name = name;
    return book;
}
export async function bindNewBook(book: Book, written?: (name: string) => void): Promise<string> {
    // 同一浏览器两个标签页同时导入同名卡，也必须依次读取列表、分配名称和保存。
    const locks = globalThis.navigator?.locks;
    if (locks) return locks.request('persona-manager-new-book', () => writeBook(book, written));
    return writeBook(book, written);
}
async function writeBook(book: Book, written?: (name: string) => void): Promise<string> {
    const host = api();
    if (!host.getWorldInfoNames || !host.convertCharacterBook || !host.getRequestHeaders || !host.updateWorldInfoList) {
        throw new Error('hostVersion');
    }
    // 与 1.20.1 原生列表共用同源接口。这里只需要最新书名，失败时不能拿旧列表覆盖同名书。
    // updateWorldInfoList 遇到 HTTP 错误会静默返回，且会重建两个原生下拉框，留到落盘后调用一次。
    const names = await freshNames(host);
    const name = uniqueBook(book.name, names);
    // 1.20.1 会把转换输入保留为 originalData，原生编辑和删除却按 uid 查找它。
    // 只给落盘的副本补上 uid，避免删掉的条目在编号复用时又出现在分享卡里。
    const entries = book.entries.map(entry => ({ ...entry, uid: entry.id }));
    const native = host.convertCharacterBook({ ...book, name, entries });
    // 1.20.1 的转换器不写此字段，首次读取会自动迁移、整本回写并发出更新事件。
    // 不导入来源卡的本地角色过滤器。每条独立初始化，避免编辑一条时影响其余条目。
    for (const entry of Object.values(native.entries)) entry.characterFilter ??= [];
    // 新书单独走同源接口。原生编辑器的立即保存会取消其他书正在等待的防抖保存。
    const response = await fetch('/api/worldinfo/edit', {
        method: 'POST', headers: host.getRequestHeaders(), mode: 'same-origin', redirect: 'error',
        body: JSON.stringify({ name, data: native }),
    });
    if (!response.ok || (await response.json())?.ok !== true) throw new Error('bookFail');
    written?.(name);
    await confirmBook(name, native);
    return name;
}

export async function confirmBook(name: string, native?: unknown) {
    const host = api();
    try {
        await host.updateWorldInfoList();
        if (!worlds().includes(name)) throw new Error('missingBook');
    } catch { throw new Error('bookRefresh'); }
    const changed = host.eventTypes.WORLDINFO_UPDATED;
    if (!changed) return;
    // 首次刷新失败后只保留名字。再次确认时按需取书，避免大对象长期跟着草稿。
    const data = native ?? await host.loadWorldInfo(name).catch(() => undefined);
    if (data) await host.eventSource.emit(changed, name, data).catch(() => {});
}

async function freshNames(host: Context, signal?: AbortSignal): Promise<string[]> {
    const result = await fetch('/api/settings/get', {
        method: 'POST', headers: host.getRequestHeaders(), mode: 'same-origin', redirect: 'error',
        body: '{}', signal: signal ?? AbortSignal.timeout?.(30000) ?? null,
    });
    if (!result.ok) throw new Error('bookFail');
    const names: unknown = (await result.json())?.world_names;
    if (!Array.isArray(names) || names.some(x => typeof x !== 'string')) throw new Error('bookFail');
    return names;
}

export function validatePerson(user: Profile): CardInfo {
    if (typeof user.name !== 'string' || typeof user.title !== 'string' || typeof user.body !== 'string') throw new Error('invalidProfile');
    if (!user.name.trim() || badName.test(user.name)) throw new Error('noName');
    if (user.name.trim().length > 160) throw new Error('longName');
    if (user.body.length > 256000 || user.title.length > 300) throw new Error('tooMuchText');
    const { limited, ...info } = cardExtras(user.notes, user.tags);
    if (limited) throw new Error('tooMuchText');
    return info;
}

// 与原生字段独立比较。原生更新可能要等头像上传，返回后再核对一次期间的外部修改。
function mergeInfo(id: string, base: CardInfo, draft: CardInfo): CardInfo | undefined {
    const editNotes = base.notes !== draft.notes;
    const editTags = !sameTags(base.tags, draft.tags);
    if (!editNotes && !editTags) return;
    const live = readInfo(id, preferences().cardInfo);
    if ((editNotes && live.notes !== base.notes && live.notes !== draft.notes) ||
        (editTags && !sameTags(live.tags, base.tags) && !sameTags(live.tags, draft.tags))) throw new Error('conflict');
    const notes = editNotes ? draft.notes : live.notes;
    const tags = editTags ? draft.tags : live.tags;
    return { ...(notes ? { notes } : {}), ...(tags ? { tags } : {}) };
}

function fields(profile: Profile, world: string): Record<string, string> {
    return {
        name: profile.name.trim(), title: profile.title, description: profile.body,
        descriptionPosition: String(profile.position), descriptionDepth: String(profile.depth),
        descriptionRole: String(profile.role), lorebook: world,
    };
}

export async function storePerson(id: string | null, profile: Profile, world: string, photo: Blob | null, original?: Item): Promise<string> {
    const draft = validatePerson(profile);
    if (id && (!hasItem(id) || (original && original.id !== id))) throw new Error('missing');
    if (draft.notes || draft.tags || original?.user.notes || original?.user.tags) writableHost();
    let base: CardInfo = {};
    const args = fields(profile, world);
    if (photo) {
        args.avatar = await dataUrl(photo);
        args.avatarPromptResize = 'false';
    }
    if (id) {
        await verifyTarget(id);
        const host = api().powerUserSettings;
        const before = host.persona_descriptions[id] ?? {};
        if (!Object.hasOwn(host.personas, id)) throw new Error('missing');
        const live = nativeItem(id, host.personas[id], before);
        const current = fields(live.user, live.world);
        // 以打开时的人设为基线。用户未编辑的字段，即使已被主机修改也不能写回。
        const initial = original ? fields(original.user, original.world) : current;
        for (const key of Object.keys(current)) {
            if (initial[key] === args[key] || current[key] === args[key]) delete args[key];
            else if (current[key] !== initial[key]) throw new Error('conflict');
        }
        base = original?.user ?? readInfo(id, preferences().cardInfo);
        const info = mergeInfo(id, base, draft);
        if (!Object.keys(args).length) {
            if (info) writeInfo(id, info);
            return id;
        }
        args.persona = id;
    } else args.select = 'false';
    const prior = id ? undefined : new Set(Object.keys(api().powerUserSettings.personas));
    const saved = await invoke(id ? 'update' : 'create', args);
    if (!saved || (id && id !== saved) || prior?.has(saved) || !hasItem(saved)) throw new Error('saveFail');
    const info = id ? mergeInfo(saved, base, draft) : draft;
    if (info) writeInfo(saved, info);
    return saved;
}
