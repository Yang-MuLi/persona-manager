import { normalizeBook, prepareNativeEntries, uniqueBook, type Book } from './lore.js';
import { chatTarget, clearExtras, confirmSelection, connectedIds, connectionTarget, ensureDescription, matchesSelection, readAvatar,
    reconcileOwners, unconfirmedSelection, verifyOwner } from './connections.js';
import { cardExtras, imageLimit, placement, type Profile } from './profile.js';
import { boundedRead, dataUrl } from './jobs.js';
import type { Artwork } from './art.js';

type Command = { callback(args: Record<string,string>, value?: string): string | Promise<string> };
type Details = { description?: string; title?: string; position?: number; depth?: number; role?: number; lorebook?: string; pmxIdentity?: string;
    connections?: { type: 'character' | 'group'; id: string }[] };
type CardInfo = Pick<Profile, 'notes' | 'tags'>;
export type Unlinked = { token?: string; cardInfo?: CardInfo; illustration?: Artwork; favorite?: true;
    restoreConflict?: true; restoreName?: string | null };
type Prefs = {
    language?: 'zh' | 'en' | 'auto'; favorites?: string[]; grid?: boolean; perPage?: number;
    illustrations?: Record<string, Artwork>;
    cardInfo?: Record<string, CardInfo>;
    owners?: Record<string, string>;
    unlinked?: Record<string, Unlinked[]>;
};
export type Lock = 'chat' | 'character' | 'default';
type Context = {
    name1?: string;
    accountStorage?: { getItem(name: string): string | null };
    getRequestHeaders(): Record<string,string>;
    powerUserSettings: { personas: Record<string,string>; persona_descriptions: Record<string,Details>;
        persona_description?: string; persona_description_lorebook?: string; persona_description_position?: number;
        persona_description_role?: number; persona_description_depth?: number;
        default_persona?: string | null; persona_sort_order?: string; persona_allow_multi_connections?: boolean;
        persona_auto_lock?: boolean };
    chatMetadata?: { persona?: string; tainted?: boolean };
    getCurrentChatId(): string | undefined;
    isGenerating?(): boolean;
    saveMetadata?(): Promise<unknown>;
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
    eventSource: { on(event: string, callback: (name?: string, next?: string) => void): void; removeListener(event: string, callback: (name?: string, next?: string) => void): void;
        makeFirst?(event: string, callback: (name?: string) => void): void;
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
declare global { interface Window { SillyTavern: { getContext(): Context; libs?: { Fuse?: Search; sha256?(text: string): string } } } }
export const api = () => window.SillyTavern.getContext();

export const preferences = (): Prefs => api().extensionSettings?.personaManager ?? {};
// 原生恢复和补建没有事件，复制、分享、打包取图时都要能独立核对。
export function linkedPreferences(id: string, ctx = api()): Prefs {
    verifyOwner(ctx, id);
    return ctx.extensionSettings?.personaManager ?? {};
}
type View = { grid?: boolean; perPage?: number; order?: 'asc' | 'desc' };
const viewKey = 'persona-manager.view.v1';
// 列表布局属于当前浏览器。酒馆的保存接口会整份写回设置，不能为一次翻页重写其他设备的正文。
export function viewPrefs(): View {
    try {
        const data = JSON.parse(localStorage.getItem(viewKey) || '{}');
        return {
            ...(typeof data.grid === 'boolean' ? { grid: data.grid } : {}),
            ...(Number.isInteger(data.perPage) ? { perPage: data.perPage } : {}),
            ...(data.order === 'asc' || data.order === 'desc' ? { order: data.order } : {}),
        };
    } catch { return {}; }
}
function saveView(changes: View) {
    try { localStorage.setItem(viewKey, JSON.stringify({ ...viewPrefs(), ...changes })); }
    catch { /* 浏览器禁用存储时，仅本次窗口生效。 */ }
}
export function favoriteIds(): string[] {
    const ctx = api();
    const prefs = ctx.extensionSettings?.personaManager;
    if (prefs) reconcileOwners(ctx, [...(Array.isArray(prefs.favorites) ? prefs.favorites : []),
        ...Object.keys(prefs.unlinked ?? {})], 'verify');
    const ids = prefs?.favorites;
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
}
export function forgetFavorite(id: string) {
    const ids = favoriteIds();
    if (ids.includes(id)) remember({ favorites: ids.filter(other => other !== id) }, id);
}

function writableHost() {
    const host = api();
    if (!host.extensionSettings || typeof host.saveSettingsDebounced !== 'function') throw new Error('hostVersion');
    return host;
}

// 酒馆先返回人设 ID，再合并保存设置。只在提交时等它的成功通知，复用同一个防抖队列。
// 超时只表示没等到确认，不能回滚头像或用另一个 ID 重建人设。
export function confirmSettings(signal: AbortSignal, waiting: () => void) {
    const ctx = api(), source = ctx.eventSource, updated = ctx.eventTypes?.SETTINGS_UPDATED;
    if (!updated || !source?.on || !source.removeListener) return true;
    if (signal.aborted) return false;
    waiting();
    return new Promise<boolean>(resolve => {
        // 1.20.2 的 SETTINGS_UPDATED 不含请求编号。先于原生 1 秒防抖排队，
        // 这段时间内收到的一定是上一次保存的通知，不能据此提前关窗。
        let ready = false;
        const gate = setTimeout(() => { ready = true; }, 1000);
        const saved = () => { if (ready) finish(true); };
        const stop = () => finish(false);
        const timer = setTimeout(stop, 10000);
        const finish = (ok: boolean) => {
            clearTimeout(gate);
            clearTimeout(timer);
            source.removeListener(updated, saved);
            signal.removeEventListener('abort', stop);
            resolve(ok);
        };
        source.on(updated, saved);
        signal.addEventListener('abort', stop, { once: true });
        try { ctx.saveSettingsDebounced(); }
        catch { stop(); }
    });
}

export function remember(patch: Omit<Prefs, 'language'>, id?: string) {
    const { grid, perPage, ...shared } = patch;
    if (grid !== undefined || perPage !== undefined) {
        saveView({ ...(grid !== undefined ? { grid } : {}), ...(perPage !== undefined ? { perPage } : {}) });
        if (!Object.keys(shared).length) return;
    }
    const host = writableHost();
    if (id) {
        verifyOwner(host, id);
        if (shared.favorites?.includes(id)) ensureDescription(host, id, 'favoritePending');
        else if (Object.hasOwn(shared.cardInfo ?? {}, id) || Object.hasOwn(shared.illustrations ?? {}, id)) ensureDescription(host, id);
    }
    host.extensionSettings.personaManager = { ...host.extensionSettings.personaManager, ...shared };
    if (id) reconcileOwners(host, [id], 'write');
    else if (shared.favorites) reconcileOwners(host, shared.favorites, 'write');
    host.saveSettingsDebounced();
}

// 读取时复制标签，避免草稿或副本直接改到已保存的数组。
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
function sameNativeFields(a: Profile, b: Profile) {
    return a.name === b.name && a.title === b.title && a.position === b.position &&
        a.depth === b.depth && a.role === b.role && a.body === b.body;
}
export function sameProfile(a: Profile, b: Profile) {
    return sameNativeFields(a, b) && a.notes === b.notes && sameTags(a.tags, b.tags);
}

function writeInfo(id: string, info: CardInfo) {
    const refs = linkedPreferences(id).cardInfo;
    if (info.notes || info.tags?.length) {
        const old = refs && Object.hasOwn(refs, id) ? refs[id] : undefined;
        if (old?.notes === info.notes && sameTags(old?.tags, info.tags)) return;
        remember({ cardInfo: { ...refs, [id]: info } }, id);
    } else if (refs && Object.hasOwn(refs, id)) {
        const next = { ...refs };
        delete next[id];
        remember({ cardInfo: next }, id);
    }
}

export function syncCardInfo(id: string, from?: string) {
    const { limited, ...info } = from && hasItem(from) ? readInfo(from, linkedPreferences(from).cardInfo) : {};
    writeInfo(id, info);
}

export type Item = { id: string; user: Profile; world: string; invalid?: true };
// null 表示打开时只有姓名。之后出现的描述可能属于同 ID 的另一人，不能直接接收旧稿。
const ownersAtRead = new WeakMap<Item, Details | null>();

export function replaced(item: Item) {
    const original = ownersAtRead.get(item);
    return original !== undefined && (api().powerUserSettings.persona_descriptions[item.id] ?? null) !== original;
}
export const hasItem = (id: string) => Object.hasOwn(api().powerUserSettings.personas, id);
const validAvatar = (id: string) => typeof id === 'string' && !!id && id !== '.' && id !== '..' && !/[\\/\x00-\x1f\ud800-\udfff]/u.test(id);
const badName = /[<>\x00-\x1f]/;
const displayText = (v: unknown) => typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';

// 原版 JSON 恢复只检查外层结构。卡册和保存基线共用同一份显示规则，不把容错结果当成用户编辑。
function nativeItem(id: string, rawName: unknown, desc: Details, refs?: Prefs['cardInfo']): Item {
    const name = displayText(rawName);
    const { position, depth, role } = placement(desc.position, desc.depth, desc.role);
    const user: Profile = {
        name, title: displayText(desc.title), body: displayText(desc.description), position,
        depth: typeof desc.depth === 'number' && Number.isFinite(desc.depth) ? desc.depth : depth,
        role: typeof desc.role === 'number' && Number.isFinite(desc.role) ? desc.role : role,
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
    const { powerUserSettings: host } = ctx;
    if (!Object.hasOwn(host.personas ?? {}, id)) return;
    return readItem(id, host, linkedPreferences(id, ctx).cardInfo);
}

function readItem(id: string, host: Context['powerUserSettings'], info?: Prefs['cardInfo']) {
    const details = host.persona_descriptions[id];
    const item = nativeItem(id, host.personas[id], details ?? {}, info);
    ownersAtRead.set(item, details ?? null);
    return item;
}

// 原版允许超长称号。只切换身份时无需改写或截断它，保存和分享仍然执行原来的完整校验。
export function canActivate(item: Item) {
    if (!item.invalid) return true;
    if (item.user.title.length <= 300) return false;
    const ctx = api(), host = ctx.powerUserSettings;
    const details = host.persona_descriptions[item.id];
    return !!details && typeof details.title === 'string' &&
        !nativeItem(item.id, host.personas[item.id], { ...details, title: '' }, linkedPreferences(item.id, ctx).cardInfo).invalid;
}

export function list(): Item[] {
    const ctx = api();
    const ids = Object.keys(ctx.powerUserSettings.personas ?? {});
    // 一次同步读取只核对一次归属。恢复后没有本地标记的卡也要批量处理，不能逐张扫描收藏。
    const prefs = ctx.extensionSettings?.personaManager;
    if (prefs && (prefs.owners || prefs.unlinked || prefs.illustrations || prefs.cardInfo || prefs.favorites?.length)) {
        reconcileOwners(ctx, ids, 'verify');
    }
    return ids.map(id => readItem(id, ctx.powerUserSettings, prefs?.cardInfo));
}
// 1.20.1 的文件路由在 Express 解码后又调用一次 decodeURIComponent。
// 只有文件名里的字面 % 要多保留一层，缩略图的查询参数仍只编码一次。
export function fileSegment(id: string) {
    return encodeURIComponent(id.replaceAll('%', '%25'));
}
export function portrait(id: string, small = false): string {
    if (!validAvatar(id)) return '/img/user-default.png';
    return small ? '/thumbnail?type=persona&file=' + encodeURIComponent(id) : '/User%20Avatars/' + fileSegment(id);
}
type ImageHeaders = (headers: Headers) => void;
export async function loadPortrait(id: string, signal: AbortSignal, onHeaders?: ImageHeaders): Promise<Blob> {
    if (!hasItem(id)) throw new Error('missing');
    return fetchImage(portrait(id), signal, 'photoFail', onHeaders);
}

export async function fetchImage(path: string, signal: AbortSignal, error: 'badPng' | 'photoFail', onHeaders?: ImageHeaders): Promise<Blob> {
    const r = await fetch(path, { cache: 'no-store', mode: 'same-origin', redirect: 'error', signal });
    const length = Number(r.headers.get('content-length'));
    if (!r.ok || length > imageLimit) {
        void r.body?.cancel().catch(() => {});
        throw new Error(!r.ok ? error : 'tooLarge');
    }
    if (!r.body) throw new Error(error);
    onHeaders?.(r.headers);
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
export async function current() {
    const ctx = api();
    if (unconfirmedSelection.has(ctx.powerUserSettings)) return '';
    const id = await readAvatar(ctx);
    return matchesSelection(id, ctx.powerUserSettings) ? id : '';
}

// 原生「角色转人设」覆盖同名的当前人设时只同步正文。沿用宿主刚写入的描述记录，
// 让它随后重绘面板和保存设置时一起使用新的世界书和注入位置。
export async function refreshConverted(id: string) {
    if (await current() !== id) return;
    const ctx = api(), prefs = ctx.powerUserSettings, next = prefs.persona_descriptions[id];
    if (!next || prefs.persona_description !== next.description || next.position !== 0 || next.lorebook !== '' ||
        typeof next.depth !== 'number' || typeof next.role !== 'number') return;
    prefs.persona_description_lorebook = next.lorebook;
    prefs.persona_description_position = next.position;
    prefs.persona_description_depth = next.depth;
    prefs.persona_description_role = next.role;
}

export function collidesWithName(id: string | undefined, active: string) {
    const name = api().powerUserSettings.personas[active];
    return !!id && id !== active && typeof name === 'string' && name.localeCompare(id, undefined, { sensitivity: 'base' }) === 0;
}

async function verifyTarget(id: string) {
    if (!hasItem(id)) throw new Error('missing');
    const resolved = await invoke('get', { persona: id, field: 'avatar', return: 'pipe' });
    if (resolved === id) return;
    throw new Error(collidesWithName(id, resolved) ? 'avatarCollision' : 'missing');
}
export async function activate(id: string, stillCurrent?: () => boolean) {
    if (id !== id.trim()) throw new Error('avatarIdUnsafe');
    await verifyTarget(id);
    if (stillCurrent && !stillCurrent()) throw new Error('staleAction');
    const before = api(), target = chatTarget(before), metadata = before.chatMetadata, oldLock = metadata?.persona;
    const openingGroup = !!before.groupId && before.powerUserSettings.persona_auto_lock && !metadata?.tainted;
    await invoke('set', { mode: 'lookup' }, id);
    if (await readAvatar() !== id || !hasItem(id)) throw new Error('switchFail');
    confirmSelection(before.powerUserSettings, id);
    const after = api();
    if (!target || chatTarget(after) !== target || oldLock === id) return;
    if (after.chatMetadata?.persona === id) await after.saveMetadata?.();
    else if (openingGroup && after.powerUserSettings.persona_auto_lock && metadata?.persona === id &&
        metadata !== after.chatMetadata && after.chatMetadata?.persona === oldLock) {
        // 只有开场白的群聊会在切换中重载，撤销刚排队的自动锁。确认仍是同一聊天、同一把旧锁才可补写。
        await toggleLock(id, 'chat', links(id, after, false));
    }
}
// 新建和复制都会在首个 await 前登记头像 ID。出现多条记录就放弃推断，不能按姓名认领。
function onlyAddedId(personas: Record<string,string>, prior: Set<string>) {
    let added: string | undefined;
    for (const id of Object.keys(personas)) {
        if (prior.has(id)) continue;
        if (added !== undefined) return;
        added = id;
    }
    return added;
}

export type CopyReceipt = SaveReceipt & { photo?: Blob };
export async function duplicate(id: string, receipt: CopyReceipt = {}) {
    await verifyTarget(id);
    const item = getItem(id);
    if (!item) throw new Error('missing');
    // 原版复制把文件名直接拼进 URL，井号后会被当成片段。只在这类文件上改用二进制副本。
    if (/[#?%]/.test(id)) {
        if (item.invalid) throw new Error('invalidProfile');
        const photo = await loadPortrait(id, AbortSignal.timeout(30000));
        const latest = getItem(id);
        if (!latest || replaced(item) || !sameProfile(latest.user, item.user) || latest.world !== item.world) throw new Error('conflict');
        receipt.photo = photo;
        return storePerson(null, item.user, item.world, photo, undefined, receipt);
    }
    const host = api().powerUserSettings;
    const prior = new Set(Object.keys(host.personas));
    const operation = invoke('duplicate', { persona: id, select: 'false' });
    // 原版在等待头像上传前登记副本。只认领同步出现且之后仍为同一份资料的记录。
    const added = onlyAddedId(host.personas, prior);
    // 只登记了姓名的副本可能在复制事件同步附注时才补描述，不能提前按姓名认领。
    const created = added && host.persona_descriptions[added] ? getItem(added) : undefined;
    let copy: string;
    try { copy = await operation; }
    catch (error) {
        const live = created && getItem(created.id);
        if (!created || !live || replaced(created) || replaced(item) || live.world !== item.world ||
            !sameNativeFields(live.user, item.user)) throw error;
        copy = created.id;
        receipt.lateFailure = true;
    }
    if (!copy || prior.has(copy) || !hasItem(copy)) throw new Error('saveFail');
    if (replaced(item) || (created && created.id === copy && replaced(created))) throw new Error('conflict');
    syncCardInfo(copy, id);
    if (receipt.lateFailure) {
        // 原版在头像上传后才保存。中断时先保存副本及附注，再沿用头像核验和补传流程。
        api().saveSettingsDebounced();
        const photo = await loadPortrait(id, AbortSignal.timeout(10000)).catch(() => undefined);
        if (replaced(item) || !created || replaced(created) || !hasItem(copy)) throw new Error('conflict');
        if (photo) receipt.photo = photo;
    }
    return copy;
}
export async function remove(id: string) {
    await verifyTarget(id);
    // 保留酒馆自己的二次确认，取消时不删除也不重绘编辑状态。
    // 删除命令返回成功时，原版也可能没有找到下一张头像。先等真实切换事件，取消则还原。
    const selected = await current(), settings = api().powerUserSettings;
    if (selected === id) unconfirmedSelection.add(settings);
    let result: string;
    try { result = await invoke('delete', { persona: id, silent: 'false' }); }
    catch (error) {
        if (hasItem(id)) throw error;
        result = 'true';
    } finally {
        if (selected === id && Object.hasOwn(settings.personas, id)) unconfirmedSelection.delete(settings);
    }
    if (result !== 'true' || hasItem(id)) {
        // 原生命令取消和头像不存在都返回 false。只对仍在册的记录复查，不代替用户删除设置。
        if (result === 'false' && hasItem(id) && validAvatar(id)) {
            if (await avatarExists(id).catch(() => undefined) === false) throw new Error('missingAvatar');
        }
        return false;
    }
    clearExtras(api(), id);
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
function contactsOf(connections: NonNullable<Details['connections']>, ctx: Context) {
    const bound = connections.filter(e => (e?.type === 'group' || e?.type === 'character') && typeof e.id === 'string' && e.id.trim());
    if (!bound.length) return [];
    if (bound.length < 4) return bound.map(({ type, id }) => {
        const target = type === 'group' ? ctx.groups?.find(g => g?.id === id) : ctx.characters?.find(c => c?.avatar === id);
        return { type, id, name: target?.name || id, missing: !target };
    });
    const people = new Map<string, string>(), groups = new Map<string, string>();
    if (bound.some(e => e.type === 'character')) {
        for (const c of ctx.characters ?? []) if (c?.avatar && !people.has(c.avatar)) people.set(c.avatar, c.name || c.avatar);
    }
    if (bound.some(e => e.type === 'group')) {
        for (const g of ctx.groups ?? []) if (g?.id && !groups.has(g.id)) groups.set(g.id, g.name || g.id);
    }
    return bound.map(({ type, id }) => {
        const name = (type === 'group' ? groups : people).get(id);
        return { type, id, name: name || id, missing: !name };
    });
}
export function links(id: string, ctx = api(), details = true) {
    const bound = ctx.powerUserSettings.persona_descriptions[id]?.connections;
    const flags = linkFlags(id, ctx);
    const chat = chatTarget(ctx), contact = connectionTarget(ctx);
    const linked = contact ? connectedIds(ctx) : [];
    const chatLock = ctx.chatMetadata?.persona, global = ctx.powerUserSettings.default_persona;
    const contacts = details && Array.isArray(bound) ? contactsOf(bound, ctx) : [];
    const expected = chatLock || (linked.length > 1 && ctx.powerUserSettings.persona_allow_multi_connections
        ? undefined : linked[0] || global);
    return {
        flags, hasChat: !!chat, hasCharacter: !!contact,
        temporary: !!expected && expected !== id,
        targets: { chat: JSON.stringify([chat, chatLock]), character: JSON.stringify([contact, linked,
            !!ctx.powerUserSettings.persona_allow_multi_connections]), default: global },
        contacts, names: contacts.map(c => c.name),
    };
}
export async function toggleLock(id: string, type: Lock, menu?: ReturnType<typeof links>) {
    if (await current() !== id) throw new Error('missing');
    const ctx = api();
    if (!matchesSelection(id, ctx.powerUserSettings)) throw new Error('missing');
    const state = links(id, ctx, false);
    if (type === 'character' && !state.hasCharacter || type === 'chat' && !state.hasChat) throw new Error('noChat');
    if (menu && (menu.targets[type] !== state.targets[type] || menu.flags[type] !== state.flags[type])) {
        throw new Error('staleAction');
    }
    const enable = !state.flags[type], target = type === 'chat' ? chatTarget(ctx) : '';
    await invoke('lock', { type }, enable ? 'on' : 'off');
    const after = api();
    if (target && chatTarget(after) !== target) throw new Error('staleAction');
    if (linkFlags(id, after)[type] !== enable) throw new Error('failed');
    if (target && enable) await after.saveMetadata?.();
}
export function setSort(dir: 'asc' | 'desc') {
    saveView({ order: dir });
}
export const worlds = (): string[] => api().getWorldInfoNames?.() ?? [];
export async function checkBinding(name: string) {
    // 只在改绑已有世界书时读一次库目录，普通文字修改和解除绑定不额外发请求。
    if (!worlds().includes(name) || !(await freshNames(api())).includes(name)) throw new Error('missingBook');
}
export function stillBound(id: string, name: string) {
    const host = api();
    return Boolean(name && Object.hasOwn(host.powerUserSettings.personas, id) &&
        host.powerUserSettings.persona_descriptions[id]?.lorebook === name && host.getWorldInfoNames().includes(name));
}
function bookReadError(reason: unknown, signal?: AbortSignal) {
    if (signal?.aborted) return new Error('cancel');
    return new Error(reason instanceof Error && reason.name === 'TimeoutError' ? 'readTimeout' : 'bookReadFailed');
}

// 原生 loadWorldInfo 会复用页面缓存，旧格式还会触发迁移写回。备份和导出只读服务器已保存的副本。
async function diskBook(name: string, signal?: AbortSignal): Promise<unknown> {
    const host = api();
    if (!host.getRequestHeaders) throw new Error('hostVersion');
    const result = await fetch('/api/worldinfo/get', {
        method: 'POST', headers: host.getRequestHeaders(), mode: 'same-origin', redirect: 'error', cache: 'no-store',
        body: JSON.stringify({ name }), signal: signal ?? AbortSignal.timeout(30000),
    }).catch(reason => { throw bookReadError(reason, signal); });
    if (signal?.aborted) throw new Error('cancel');
    if (!result.ok) throw new Error(result.status === 404 ? 'missingBook' : 'bookReadFailed');
    try { return await result.json(); }
    catch (reason) {
        if (!signal?.aborted && reason instanceof SyntaxError) throw new Error('badBook');
        throw bookReadError(reason, signal);
    }
}

export async function readBook(name: string, signal?: AbortSignal): Promise<Book> {
    if (signal?.aborted) throw new Error('cancel');
    const host = api();
    if (!name || !host.getWorldInfoNames?.()?.includes(name)) throw new Error('missingBook');
    const raw = await diskBook(name, signal);
    if (signal?.aborted) throw new Error('cancel');
    const book = normalizeBook(raw, name);
    // 酒馆在文件消失时也返回空条目，只在读到空书时核对磁盘目录。
    if (!book.entries.length) {
        const names = await freshNames(host, signal).catch(reason => { throw bookReadError(reason, signal); });
        if (signal?.aborted) throw new Error('cancel');
        if (!names.includes(name)) throw new Error('missingBook');
    }
    book.name = name;
    return book;
}

export type BookTicket = { name: string; expected?: string };

// 酒馆 1.20.1 没有“仅当文件不存在才创建”的接口。短随机尾码跨设备区分导入，重试沿用同一份草稿的名字。
export function bookTicket(raw: string, kind: 'PM' | 'AI' = 'PM'): BookTicket {
    const stem = uniqueBook(raw.replace(/ · (?:PM|AI)-[a-f0-9]{10}$/, ''), []);
    const suffix = Array.from(crypto.getRandomValues(new Uint8Array(5)), n => n.toString(16).padStart(2, '0')).join('');
    return { name: stem + ' · ' + kind + '-' + suffix };
}

export async function bindNewBook(book: Book, written?: (name: string) => void, ticket = bookTicket(book.name)): Promise<string> {
    const locks = globalThis.navigator?.locks;
    if (locks) return locks.request('persona-manager-new-book', () => writeBook(book, ticket, written));
    return writeBook(book, ticket, written);
}

async function writeBook(book: Book, ticket: BookTicket, written?: (name: string) => void): Promise<string> {
    const host = api();
    if (!host.getWorldInfoNames || !host.convertCharacterBook || !host.getRequestHeaders || !host.updateWorldInfoList) {
        throw new Error('hostVersion');
    }
    const names = await freshNames(host);
    const { name } = ticket;
    const canonical = (value: string) => value.normalize('NFKC').toUpperCase().replace(/[. ]+$/, '');
    const key = canonical(name);
    const exists = names.some(other => canonical(other) === key);
    // 原生编辑和删除按 uid 查原始条目。只补副本，避免编号复用时带出已删内容。
    const entries = book.entries.map(entry => ({ ...entry, uid: entry.id }));
    const native = host.convertCharacterBook({ ...book, name, entries });
    prepareNativeEntries(native.entries, book.entries);
    const expected = JSON.stringify(native);
    if (exists) {
        // 回执丢失后，必须同时匹配本次导入记录、书名与整本内容，才可以接着绑定。
        if (!names.includes(name) || ticket.expected !== expected || JSON.stringify(await diskBook(name)) !== expected) {
            throw new Error('bookConflict');
        }
    } else {
        ticket.expected = expected;
        const response = await fetch('/api/worldinfo/edit', {
            method: 'POST', headers: host.getRequestHeaders(), mode: 'same-origin', redirect: 'error',
            body: JSON.stringify({ name, data: native }), signal: AbortSignal.timeout(30000),
        }).catch(() => undefined);
        if (!response?.ok || (await response.json().catch(() => null))?.ok !== true) {
            // 网络中断不代表服务器没收到请求。先核对写入结果，仍不确定则由同一张草稿重试。
            const actual = await diskBook(name).catch(() => undefined);
            if (JSON.stringify(actual) !== expected) throw new Error('bookUnconfirmed');
        }
    }
    written?.(name);
    await confirmBook(ticket);
    return name;
}

export async function confirmBook(ticket: BookTicket) {
    const host = api();
    const { name } = ticket;
    try {
        // 原版刷新没有超时。写书已经确认，只限制等待目录的时间，不重发写请求。
        await boundedRead(new AbortController(), () => host.updateWorldInfoList());
        if (!worlds().includes(name)) throw new Error('missingBook');
    } catch { throw new Error('bookRefresh'); }
    const data = await verifyBook(ticket);
    const changed = host.eventTypes?.WORLDINFO_UPDATED;
    if (changed) {
        try { await host.eventSource.emit(changed, name, data); } catch { /* 不因其他扩展的监听异常重复建书。 */ }
    }
}

async function verifyBook({ name, expected }: BookTicket) {
    const data = await diskBook(name).catch(() => { throw new Error('bookReadback'); });
    if (!expected || JSON.stringify(data) !== expected) throw new Error('bookConflict');
    return data;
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
function mergeInfo(id: string, base: CardInfo, draft: CardInfo, start: CardInfo = base): CardInfo | undefined {
    const editNotes = base.notes !== draft.notes;
    const editTags = !sameTags(base.tags, draft.tags);
    if (!editNotes && !editTags) return;
    const live = readInfo(id, linkedPreferences(id).cardInfo);
    if ((editNotes && live.notes !== draft.notes && (live.notes !== base.notes || live.notes !== start.notes)) ||
        (editTags && !sameTags(live.tags, draft.tags) &&
            (!sameTags(live.tags, base.tags) || !sameTags(live.tags, start.tags)))) throw new Error('conflict');
    const refs = preferences().cardInfo;
    const raw = refs && Object.hasOwn(refs, id) ? refs[id] : undefined;
    // 超限的历史资料只在显示时截短，写另一个字段不能顺手把原文截断。
    const notes = editNotes ? draft.notes : raw?.notes;
    const tags = editTags ? draft.tags : raw?.tags;
    return { ...(notes ? { notes } : {}), ...(tags ? { tags } : {}) };
}

function fields(profile: Profile, world: string): Record<string, string> {
    return {
        name: profile.name, title: profile.title, description: profile.body,
        descriptionPosition: String(profile.position), descriptionDepth: String(profile.depth),
        descriptionRole: String(profile.role), lorebook: world,
    };
}

export type SaveReceipt = { id?: string; lateFailure?: boolean; renamed?: Item; created?: Item };

// 新建时所有原生字段都会提交。未填写的扩展字段则留给同页的其他写入者。
export function matchesCreation(item: Item, user: Profile, world: string) {
    const { notes, tags } = validatePerson(user);
    return sameNativeFields(item.user, { ...user, name: user.name.trim() }) && item.world === world &&
        (!notes || item.user.notes === notes) && (!tags || sameTags(item.user.tags, tags));
}

export async function avatarExists(id: string) {
    if (!hasItem(id) || !validAvatar(id)) throw new Error('missing');
    const result = await fetch(portrait(id), { method: 'HEAD', cache: 'no-store', mode: 'same-origin',
        redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (result.status === 404) return false;
    if (!result.ok) throw new Error('avatarPending');
    return true;
}

export async function storePerson(id: string | null, profile: Profile, world: string, photo: Blob | null, original?: Item,
    receipt: SaveReceipt = {}, pendingBook?: BookTicket): Promise<string> {
    const draft = validatePerson(profile);
    if (id && (!hasItem(id) || (original && original.id !== id))) throw new Error('missing');
    if (draft.notes || draft.tags || original?.user.notes || original?.user.tags) writableHost();
    let base: CardInfo = {};
    let start: CardInfo | undefined;
    const args = fields(profile, world);
    const intended: Record<string, string> = {};
    args.name = profile.name.trim();
    if (photo) {
        args.avatar = await dataUrl(photo);
        args.avatarPromptResize = 'false';
    }
    const host = api();
    if (id) await verifyTarget(id);
    // 书的回读和通知可能早于立绘上传及头像编码。提交前只复核，不再通知或重复建书。
    if (pendingBook) {
        if (world !== pendingBook.name) throw new Error('bookConflict');
        await verifyBook(pendingBook);
        // 原生命令优先按当前姓名匹配。等书的期间一旦切换身份，头像 ID 可能指向另一张卡。
        if (id) await verifyTarget(id);
    }
    if (id) {
        const readFields = () => {
            if (original && replaced(original)) throw new Error('conflict');
            const { personas, persona_descriptions } = api().powerUserSettings;
            if (!Object.hasOwn(personas, id)) throw new Error('missing');
            const live = nativeItem(id, personas[id], persona_descriptions[id] ?? {});
            return fields(live.user, live.world);
        };
        const current = readFields();
        const initial = original ? fields(original.user, original.world) : current;
        base = original?.user ?? readInfo(id, linkedPreferences(id).cardInfo);
        if (base.notes !== draft.notes || !sameTags(base.tags, draft.tags)) {
            start = readInfo(id, linkedPreferences(id).cardInfo);
        }
        // 以打开时的人设为基线。用户未编辑的字段，即使已被主机修改也不能写回。
        for (const key of Object.keys(initial)) {
            if (initial[key] === (key === 'name' ? profile.name : args[key])) delete args[key];
            else intended[key] = args[key]!;
        }
        const reconcile = (now: Record<string, string>) => {
            for (const [key, value] of Object.entries(intended)) {
                if (now[key] === value) delete args[key];
                else if (now[key] !== initial[key] || now[key] !== current[key]) throw new Error('conflict');
            }
            return mergeInfo(id, base, draft, start);
        };
        let info = reconcile(current);
        // 1.20.1 在改名和写其他字段之间等待扩展回调。只在组合编辑时拆开，
        // 回调完成后再合并，避免把刚写入的同一字段覆盖掉。
        if (args.name && host.eventTypes?.PERSONA_RENAMED &&
            Object.keys(current).some(key => key !== 'name' && args[key] !== undefined)) {
            const name = args.name;
            const details = ensureDescription(host, id);
            if (original) ownersAtRead.set(original, details);
            try {
                if (await invoke('update', { persona: id, name }) !== id) throw new Error('saveFail');
            } finally {
                // 酒馆先改名再刷新头像列表，刷新断线时也可能已经写入。只推进同一记录的姓名基线。
                const live = api().powerUserSettings;
                if (original && live.persona_descriptions[id] === details && Object.hasOwn(live.personas, id) && live.personas[id] === name) {
                    receipt.renamed = { ...original, user: { ...original.user, name } };
                    ownersAtRead.set(receipt.renamed, details);
                }
            }
            await verifyTarget(id);
            if (pendingBook) await verifyBook(pendingBook);
            else if (args.lorebook) await checkBinding(args.lorebook);
            if (pendingBook || args.lorebook) await verifyTarget(id);
            const after = readFields();
            if (after.name !== name) throw new Error('conflict');
            info = reconcile(after);
        }
        const updateNative = Object.keys(args).length > 0;
        // 只有姓名的旧卡明确保存注释或标签时，也会补建描述用来写归属标记。
        // 在写入前记住本次自己补建的对象，避免把正常编辑误判成同 ID 覆盖。
        if (updateNative || info?.notes || info?.tags?.length) {
            const details = ensureDescription(host, id);
            if (original) ownersAtRead.set(original, details);
        }
        if (!updateNative) {
            if (info) writeInfo(id, info);
            return id;
        }
        args.persona = id;
    } else args.select = 'false';
    const prior = id ? undefined : new Set(Object.keys(host.powerUserSettings.personas));
    const changed = host.eventTypes?.[id ? 'PERSONA_UPDATED' : 'PERSONA_CREATED'];
    let observed = '', synchronous = '', announced = '';
    let created: Item | undefined;
    let syncError: unknown;
    const matchesWrite = (target: string, committed = false) => {
        if (!target || (id ? target !== id : prior?.has(target))) return false;
        if (original && replaced(original)) return false;
        if (created && (created.id !== target || replaced(created))) return false;
        const item = getItem(target);
        if (!item) return false;
        // 事件之后仍可能有另一位写者。只复查本地确实改过的字段，保留独立的修改。
        if (id && committed && ((base.notes !== draft.notes && item.user.notes !== draft.notes) ||
            (!sameTags(base.tags, draft.tags) && !sameTags(item.user.tags, draft.tags)))) return false;
        if (!id && committed) return matchesCreation(item, profile, world);
        const actual = fields(item.user, item.world);
        const expected = id ? intended : args;
        return Object.keys(actual).every(key => expected[key] === undefined || expected[key] === actual[key]);
    };
    const apply = (target: string) => {
        const info = mergeInfo(target, base, draft, start);
        if (info) writeInfo(target, info);
    };
    // 酒馆在更新事件前已排队保存，随后还会等待头像列表。趁同一轮防抖写入附注，避免旧请求晚到。
    const onWrite = (event: unknown) => {
        const data = event as { avatarId?: unknown; duplicatedFromAvatarId?: unknown; name?: unknown; description?: unknown; title?: unknown } | undefined;
        const target = id ? event : (!data?.duplicatedFromAvatarId && data?.avatarId);
        if (observed || typeof target !== 'string' || (synchronous && synchronous !== target)) return;
        // 排在前面的监听者可能已经改了正文。若稍后回执丢失，还能用原生事件和同步新增的唯一 ID 交叉核对。
        if (!id && data && data.name === args.name && data.description === args.description && data.title === args.title) announced = target;
        if (!matchesWrite(target)) return;
        observed = target;
        if (!id) created ??= getItem(target);
        try { apply(target); } catch (error) { syncError = error; }
    };
    const events = changed && typeof host.eventSource?.on === 'function' &&
        typeof host.eventSource.removeListener === 'function' ? host.eventSource : undefined;
    if (changed && events) events.on(changed, onWrite);
    let saved: string;
    try {
        const operation = invoke(id ? 'update' : 'create', args);
        if (prior) {
            const added = onlyAddedId(host.powerUserSettings.personas, prior);
            if (added) {
                created ??= getItem(added);
                if (matchesWrite(added)) synchronous = added;
            }
        }
        saved = await operation;
    } catch (error) {
        const target = observed || synchronous || (created?.id === announced ? announced : '');
        // 同字段冲突时保留原本的基线与草稿。只有附注也已提交，才进入头像重试流程。
        if (!target) throw error;
        if (created?.id === target) receipt.created = created;
        if (syncError) throw syncError;
        if (!matchesWrite(target, !!observed)) throw new Error('conflict');
        if (!observed) apply(target);
        receipt.id = target;
        receipt.lateFailure = true;
        if (!id && !photo && !await avatarExists(target).catch(() => false)) throw new Error('defaultPending');
        return target;
    } finally {
        if (changed && events) events.removeListener(changed, onWrite);
    }
    if (!saved || (id && id !== saved) || prior?.has(saved) || !hasItem(saved)) throw new Error('saveFail');
    if (!id) {
        const record = created ?? getItem(saved);
        if (!record || record.id !== saved) throw new Error('conflict');
        // 即使后面的核对失败，也要记住确切的新 ID，不能让重试再建一张。
        receipt.created = record;
    }
    if (syncError) throw syncError;
    const verify = changed || (receipt.created && !!ownersAtRead.get(receipt.created));
    if ((observed && saved !== observed) || (verify && !matchesWrite(saved, !!observed))) throw new Error('conflict');
    if (!observed) apply(saved);
    receipt.id = saved;
    return saved;
}
