import type { Unlinked } from './host.js';

// 监听改名和切换只用酒馆上下文。真正需要核对身份时才加载读写人设的模块。
const api = () => window.SillyTavern.getContext();

type Context = ReturnType<typeof api>;
type Settings = Context['powerUserSettings'];
type Connection = { type: 'character' | 'group'; id: string };
type Listener = (first?: unknown, second?: string) => void;

// 删除中断时，原版查询可能回退到第一条记录。等实际切换事件后再信任当前身份。
export const unconfirmedSelection = new WeakSet<Settings>();
// 原版删掉姓名和描述后还要等聊天保存。此时恢复同 ID，文件名相同也不能继续同步旧姓名。
// 只弱引用选中时的描述对象，原地编辑仍然有效，切换或关闭后不保留旧正文。
const selected = new WeakMap<Settings, { id: string; row?: WeakRef<Details> }>();
function trackSelection(settings: Settings, id: string) {
    const row = settings.persona_descriptions?.[id];
    const last = selected.get(settings);
    if (last?.id === id && row && last.row?.deref() === row) return;
    selected.set(settings, row && typeof row === 'object' ? { id, row: new WeakRef(row) } : { id });
}

// 原版把当前注入值与卡片分开保存。省略字段按 power-user.js 的默认值比较，深度 0 仍然有效。
// 原生面板把旧位置 1 显示为位置 0。临时姓名可独立于卡名。
export function matchesInjection(settings: Settings, id: string) {
    const row = settings.persona_descriptions?.[id];
    return settings.persona_description === (row?.description ?? '') &&
        (settings.persona_description_position ?? 0) === (row?.position === 1 ? 0 : row?.position ?? 0) &&
        (settings.persona_description_depth ?? 2) === (row?.depth ?? 2) &&
        (settings.persona_description_role ?? 0) === (row?.role ?? 0) &&
        (settings.persona_description_lorebook ?? '') === (row?.lorebook ?? '');
}

export async function readAvatar(ctx = api()) {
    const command = ctx.SlashCommandParser?.commands?.['persona-get'];
    if (!command) throw new Error('hostVersion');
    return command.callback({ field: 'avatar', return: 'pipe' }, '');
}

export function confirmSelection(settings: Settings, id: unknown) {
    if (typeof id !== 'string' || !id) return;
    if (selected.has(settings)) trackSelection(settings, id);
    unconfirmedSelection.delete(settings);
}

export const selectedAvatar = (settings: Settings) => selected.get(settings)?.id;

export function matchesSelection(id: string, settings: Settings) {
    const last = selected.get(settings);
    if (unconfirmedSelection.has(settings) || !Object.hasOwn(settings.personas, id)) return false;
    if (!last?.id) return true;
    const row = settings.persona_descriptions?.[id];
    return last.id === id && (!last.row || (!!row && last.row.deref() === row));
}

// 1.20.1 的原版 JSON 可以复用任一头像 ID，恢复时还会跳过创建事件。
// 随正常设置写入保存两边各 12 个随机字节。标记只用来核对归属，不能鉴别备份的来源。
type Prefs = NonNullable<Context['extensionSettings']['personaManager']>;
type Details = Settings['persona_descriptions'][string];
const stock = 'user-default.png';
const own = <T>(rows: Record<string, T> | undefined, id: string) =>
    rows && Object.hasOwn(rows, id) ? rows[id] : undefined;
function put<T>(rows: Record<string, T>, id: string, value: T) {
    // 头像 ID 出自原版 JSON，连 __proto__ 也只能是普通键。
    Object.defineProperty(rows, id, { value, enumerable: true, configurable: true, writable: true });
}
// 姓名只跟账号标记放在一起。原版备份里的姓名、描述可能已在另一页混合，不能拿它们互证。
const trusted = new WeakMap<Details, string>();
function rememberName(prefs: Prefs, id: string, name: string | undefined, details: Details) {
    if (!name || typeof name !== 'string') return;
    if (!prefs.ownerNames || typeof prefs.ownerNames !== 'object' || Array.isArray(prefs.ownerNames)) prefs.ownerNames = {};
    if (own(prefs.ownerNames, id) !== name) put(prefs.ownerNames, id, name);
    trusted.set(details, id);
}
function stamp(prefs: Prefs, id: string, name: string | undefined, details: Details, token?: string) {
    const mark = token ?? Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
    if (!prefs.owners || typeof prefs.owners !== 'object' || Array.isArray(prefs.owners)) prefs.owners = {};
    if (!token) details.pmxIdentity = mark;
    put(prefs.owners, id, mark);
    rememberName(prefs, id, name, details);
}
function owner(prefs: Prefs, id: string) {
    const token = own(prefs.owners, id);
    return typeof token === 'string' && token ? token : undefined;
}
function nativeMark(details?: Details) {
    return details && Object.hasOwn(details, 'pmxIdentity') && typeof details.pmxIdentity === 'string'
        ? details.pmxIdentity : undefined;
}
function differentOwner(prefs: Prefs, id: string, settings: Settings, row: Details) {
    const known = own(prefs.ownerNames, id);
    // 原地改名保留描述对象。已换对象或刷新后的同标记记录要再核对独立保存的姓名。
    return typeof known === 'string' && !!known && known !== own(settings.personas, id) && trusted.get(row) !== id;
}
const hasFields = (prefs: Prefs, id: string) => Object.hasOwn(prefs.cardInfo ?? {}, id) || Object.hasOwn(prefs.illustrations ?? {}, id);
const writable = (details?: Details): details is Details =>
    !!details && typeof details === 'object' && !Array.isArray(details) && Object.isExtensible(details);

// 1.20.2 的 duplicatePersona 只拷贝这六项。缺省值和原版一致，不能把关联列表和归属标记算进去。
function sameCopyFields(a: Details, b: Details) {
    return (a.title ?? '') === (b.title ?? '') && (a.lorebook ?? '') === (b.lorebook ?? '') &&
        (a.position ?? 0) === (b.position ?? 0) && (a.depth ?? 2) === (b.depth ?? 2) &&
        (a.role ?? 0) === (b.role ?? 0) && (a.description ?? '') === (b.description ?? '');
}

// 原版复制时先登记两份独立的描述，等头像上传完才通知。用户恰好在这期间
// 改名、改正文或称号时，只记住改动前相符的对象，不保留旧正文或按文件名猜归属。
const matchingRows = new WeakMap<Details, WeakSet<Details>>();
export function noteMatchingRows(ctx: Context, id: string) {
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs?.cardInfo && !prefs?.illustrations) return;
    const { personas, persona_descriptions: rows } = ctx.powerUserSettings;
    const row = own(rows, id);
    if (!row || typeof row !== 'object') return;
    const name = personas[id];
    let peers = matchingRows.get(row);
    for (const key in personas) {
        if (key === id || personas[key] !== name) continue;
        const other = own(rows, key);
        if (!other || typeof other !== 'object' || !sameCopyFields(row, other)) continue;
        if (!peers) {
            peers = new WeakSet();
            matchingRows.set(row, peers);
        }
        peers.add(other);
    }
}
export function canInherit(settings: Settings, from: string, to: string, event: Record<string, unknown>) {
    const { personas, persona_descriptions: rows } = settings;
    const a = own(rows, from), b = own(rows, to);
    if (!Object.hasOwn(personas, from) || !Object.hasOwn(personas, to)) return false;
    const observed = a && b && (matchingRows.get(a)?.has(b) || matchingRows.get(b)?.has(a));
    if (!observed) {
        const { name, description, title } = event;
        // 仅提供两个 ID 的旧通知可能早于描述登记。完整通知先核对来源，再逐项核对副本。
        if (name !== undefined && (name !== personas[from] || name !== personas[to])) return false;
        if (description !== undefined && description !== (a?.description ?? '')) return false;
        if (title !== undefined && title !== (a?.title ?? '')) return false;
        if ((name !== undefined || description !== undefined || title !== undefined) &&
            (!a || !b || !sameCopyFields(a, b))) return false;
    }
    // 原生先登记来源，再创建副本。在册文件名按插入顺序枚举，若先遇到副本，
    // 同 ID 的来源已被删掉重建。即使六项都相同，也不能把新主人的私注交给旧副本。
    for (const key in personas) {
        if (key === from) return true;
        if (key === to) break;
    }
    return false;
}

// 1.20.2 先登记姓名，等整批头像上传完才补描述。第二次恢复或取消选文件会清空共享控件。
// 仅将原件确有描述、尚等补齐的 ID 随正常设置保存，刷新后也不占用这些位置。
type Restore = {
    reading: number;
    slots: Map<string, { name: string; file: WeakRef<Blob> }>;
    large?: Set<string>;
};
const restores = new WeakMap<Settings, Restore>();
const observed = new WeakSet<Blob>(), invalid = new WeakSet<Blob>();
const restoreFile = () => globalThis.document?.querySelector?.<HTMLInputElement>('#personas_restore_input')?.files?.[0];
const waitingIds = (ctx: Context) => {
    const ids = ctx.extensionSettings?.personaManager?.pendingRestore;
    return Array.isArray(ids) ? ids : [];
};

// addMissingPersonas 静默创建六字段的孤立头像记录。它可能早于本次恢复，不能直接用原件覆盖。
function unnamedPlaceholder(settings: Settings, id: string) {
    const row = own(settings.persona_descriptions, id);
    return own(settings.personas, id) === '[Unnamed Persona]' && row && row.description === '' && row.title === '' &&
        row.position === 0 && row.depth === 2 && row.role === 0 && row.lorebook === '' && Reflect.ownKeys(row).length === 6;
}
function pruneRestore(ctx: Context, startup = false) {
    const settings = ctx.powerUserSettings, state = restores.get(settings);
    const prefs = ctx.extensionSettings?.personaManager;
    // 原版完成合并后清空选择框，再发设置通知。只保护这批缺行的卡，别让大备份
    // 的旧名单一直留在页面上，挡住后来手动添加的空白卡。
    if (state?.large && !restoreFile()) delete state.large;
    if (!settings?.personas || !prefs) return;
    if (startup && prefs.restoreReview) {
        for (const id of Object.keys(prefs.restoreReview)) if (!Object.hasOwn(settings.personas, id)) delete prefs.restoreReview[id];
    }
    if (!Array.isArray(prefs.pendingRestore)) return;
    const missing = waitingIds(ctx).filter(id => {
        if (typeof id !== 'string') return false;
        if (!own(settings.persona_descriptions, id) && (!startup || Object.hasOwn(settings.personas, id))) return true;
        if (unnamedPlaceholder(settings, id)) flagReview(prefs, id);
        state?.slots.delete(id);
        return false;
    });
    if (missing.length) prefs.pendingRestore = missing;
    else delete prefs.pendingRestore;
}
export function restoreInProgress(file?: Blob) {
    return !!file && observed.has(file) && !invalid.has(file);
}
export function guardRestore(ctx: Context, id: string, operation?: 'delete') {
    const settings = ctx.powerUserSettings, rows = settings.persona_descriptions;
    if (operation !== 'delete' && own(rows, id)) return;
    const active = restores.get(settings), file = restoreFile();
    if ((file && !invalid.has(file)) || active?.reading) throw new Error('restorePending');
    const waiting = waitingIds(ctx), large = active?.large;
    // 大文件不再读一遍。本页只保护选文件以后新出现的缺行卡，不影响本来就只有姓名的旧卡。
    const missing = (key: string) => !own(rows, key) && Object.hasOwn(settings.personas, key);
    // 原版每次删除都会强制重新选人，不限于删当前卡。此时还不能释放同 ID 的占位卡。
    if (operation === 'delete') {
        if (waiting.some(missing) || (large && Object.keys(settings.personas).some(key => missing(key) && !large.has(key)))) {
            throw new Error('restorePending');
        }
    } else if (waiting.includes(id) || (large && !large.has(id))) throw new Error('restorePending');
}

// 只有切换通知前刚生成的标准空占位可让给同一份仍在处理的原件。任何编辑、附加字段、
// 既有描述、同名重建、交叠选文件或恢复中断都不作自动删除，保留给用户核对。
function releasePlaceholder(ctx: Context, id: string) {
    const settings = ctx.powerUserSettings, slots = restores.get(settings)?.slots;
    const slot = slots?.get(id);
    if (!slot || !slots) return false;
    slots.delete(id);
    const file = restoreFile(), row = own(settings.persona_descriptions, id);
    if (!file || file !== slot.file.deref() || own(settings.personas, id) !== slot.name ||
        ctx.name1 !== slot.name || !selectedAvatar(settings) || selectedAvatar(settings) === id ||
        !row || Object.getPrototypeOf(row) !== Object.prototype || !matchesInjection(settings, id) ||
        !Object.hasOwn(row, 'connections') || !Array.isArray(row.connections) || row.connections.length ||
        row.description !== '' || row.title !== '' || row.position !== 0 || row.depth !== 2 ||
        row.role !== 0 || row.lorebook !== '' || Reflect.ownKeys(row).length !== 7) return false;
    return Reflect.deleteProperty(settings.persona_descriptions, id);
}

// 收藏和关联旧资料都要留出这个空位。
// 旧备份确实只有姓名时，用户主动编辑保存仍可补齐原版默认字段。
export function ensureDescription(ctx: Context, id: string, pending?: 'favoritePending' | 'extrasPending'): Details {
    const { personas, persona_descriptions: rows } = ctx.powerUserSettings;
    if (!Object.hasOwn(personas, id)) throw new Error('missing');
    const details = own(rows, id);
    if (writable(details)) return details;
    if (details != null || !rows || !Object.isExtensible(rows)) throw new Error('invalidProfile');
    if (pending) throw new Error(pending);
    guardRestore(ctx, id);
    const blank: Details = { description: '', position: 0, depth: 2, role: 0, lorebook: '', connections: [], title: '' };
    put(rows, id, blank);
    return blank;
}

function waiting(prefs: Prefs, id: string): Unlinked[] {
    const rows = own(prefs.unlinked, id);
    return Array.isArray(rows) ? rows : [];
}

// 误配可能已经进入原生正文。即使用户另加了收藏、新注释或手动关联过旧资料，仍需核对正文再分享。
function flagReview(prefs: Prefs, id: string, expected: string | true = true) {
    if (!prefs.restoreReview || typeof prefs.restoreReview !== 'object' || Array.isArray(prefs.restoreReview)) prefs.restoreReview = {};
    const previous = own(prefs.restoreReview, id);
    if (previous !== true) put(prefs.restoreReview, id, previous !== undefined && previous !== expected ? true : expected);
}
function needsReview(prefs: Prefs, id: string, row?: Details) {
    const expected = own(prefs.restoreReview, id);
    if (expected === true) return true;
    if (typeof expected !== 'string' || !row) return false;
    // 只有姓名的记录遇到另一人的备份。等实际描述落入，再排除被其他完整备份先补齐的情形。
    if (expected === (nativeMark(row) ?? '')) {
        flagReview(prefs, id);
        return true;
    }
    delete prefs.restoreReview![id];
    return false;
}
export function isRestoreConflict(ctx: Context, id: string) {
    verifyOwner(ctx, id);
    const prefs = ctx.extensionSettings?.personaManager;
    if (prefs && restores.get(ctx.powerUserSettings)?.slots.has(id) && unnamedPlaceholder(ctx.powerUserSettings, id)) {
        flagReview(prefs, id);
    }
    return !!prefs && needsReview(prefs, id, own(ctx.powerUserSettings.persona_descriptions, id));
}
export function reviewRestore(ctx: Context, id: string) {
    const host = ctx.powerUserSettings;
    const name = own(host.personas, id), row = own(host.persona_descriptions, id);
    if (!name || !row || !isRestoreConflict(ctx, id)) throw new Error('staleAction');
    const original = { ...row };
    return () => {
        const live = api(), prefs = live.extensionSettings?.personaManager;
        if (live.powerUserSettings !== host || !prefs?.restoreReview || typeof live.saveSettingsDebounced !== 'function' ||
            !isRestoreConflict(live, id) || name !== own(host.personas, id) || row !== own(host.persona_descriptions, id) ||
            nativeMark(row) !== nativeMark(original) || !sameCopyFields(row, original)) throw new Error('staleAction');
        if (restoreInProgress(restoreFile()) || restores.get(host)?.reading) throw new Error('restorePending');
        // 解除本卡的错误标记，不删除或认领旧资料，也不动后来单独保存的新资料。
        if (nativeMark(row) && !owner(prefs, id)) delete row.pmxIdentity;
        delete prefs.restoreReview[id];
        restores.get(host)?.slots.delete(id);
        if (Array.isArray(prefs.pendingRestore)) prefs.pendingRestore = prefs.pendingRestore.filter(value => value !== id);
        live.saveSettingsDebounced();
    };
}

// 选择备份时 ID 还可能被第三张卡占着。即使此刻有描述，也要核对同 ID 待认领的标记。
type RestoreCheck = { pending: number; first?: string; mixed?: true; marked?: string };
const restoreChecks = new WeakMap<Unlinked, RestoreCheck>();
export async function checkRestore(ctx: Context, file: Blob, signal?: AbortSignal) {
    if (signal?.aborted || !ctx.extensionSettings || !ctx.powerUserSettings) return;
    observed.add(file);
    const settings = ctx.powerUserSettings;
    const state: Restore = restores.get(settings) ?? { reading: 0, slots: new Map() };
    restores.set(settings, state);
    state.slots.clear();
    const { personas, persona_descriptions: rows } = settings;
    const before = new Set(Object.keys(personas));
    const partial = new Map([...before].filter(id => !Object.hasOwn(rows, id)).map(id => [id, personas[id]]));
    pruneRestore(ctx);
    const prefs = ctx.extensionSettings?.personaManager;
    const ids = new Set([...Object.keys(prefs?.owners ?? {}), ...Object.keys(prefs?.unlinked ?? {})]);
    if (ids.size) reconcileOwners(ctx, [...ids].filter(id => !Object.hasOwn(rows, id)), 'verify');
    const checks = prefs ? [...ids].flatMap(id => waiting(prefs, id)
        .filter(entry => typeof entry?.token === 'string' && entry.token && !entry.restoreConflict)
        .map(entry => ({ id, entry, name: own(personas, id), occupied: Object.hasOwn(rows, id),
            check: restoreChecks.get(entry) ?? { pending: 0 } }))) : [];
    // 不和原生文件读取器并行展开超大 JSON。无法核对的资料保留在待确认列表。
    if (file.size > 6 * 1024 * 1024) {
        state.large ??= before;
        for (const { entry } of checks) entry.restoreName = null;
        return;
    }
    state.reading++;
    for (const { entry, check } of checks) {
        check.pending++;
        restoreChecks.set(entry, check);
    }
    try {
        const text = await file.text();
        if (signal?.aborted) return;
        const backup: Partial<Settings> = JSON.parse(text);
        if (!backup?.personas || typeof backup.personas !== 'object' || !backup.persona_descriptions ||
            typeof backup.persona_descriptions !== 'object') {
            invalid.add(file);
            return;
        }
        const waiting = new Set(waitingIds(ctx));
        const reference = new WeakRef(file);
        for (const id of Object.keys(backup.persona_descriptions)) {
            const name = own(backup.personas, id), row = own(backup.persona_descriptions, id);
            if (!writable(row) || (!name && !own(personas, id))) continue;
            if (name && name !== '[Unnamed Persona]' && row.description && unnamedPlaceholder(settings, id)) {
                flagReview(ctx.extensionSettings.personaManager ??= {}, id);
            }
            if (partial.get(id) && name && partial.get(id) !== name && (row.description || row.title || row.lorebook)) {
                flagReview(ctx.extensionSettings.personaManager ??= {}, id, nativeMark(row) ?? '');
            }
            if (Object.hasOwn(rows, id)) continue;
            waiting.add(id);
            if (state.reading === 1 && !before.has(id) && typeof name === 'string' && name &&
                typeof row.description === 'string' && row.description) state.slots.set(id, { name, file: reference });
        }
        if (waiting.size) (ctx.extensionSettings.personaManager ??= {}).pendingRestore = [...waiting];
        for (const { id, entry, name, occupied, check } of checks) {
            const incoming = own(backup?.personas, id);
            const marked = nativeMark(own(backup?.persona_descriptions, id)) === entry.token;
            if (typeof incoming !== 'string' || !incoming) {
                if (marked && backup?.personas) entry.restoreName = null;
                continue;
            }
            if (marked && (entry.restoreName === null || occupied)) entry.restoreName = incoming;
            if (name) {
                if (marked && !occupied && incoming !== name) entry.restoreConflict = true;
                continue;
            }
            check.first ??= incoming;
            if (incoming !== check.first) check.mixed = true;
            if (marked) check.marked = incoming;
            // 文件读完的顺序不等于原版登记的顺序。差异留到实际认领时核对，跨重启也有效。
            if (check.mixed && check.marked && entry.restoreName !== null) entry.restoreName = check.marked;
        }
    } catch (error) {
        invalid.add(file);
        if (!(error instanceof SyntaxError) && !signal?.aborted) for (const { entry } of checks) entry.restoreName = null;
        throw error;
    } finally {
        state.reading--;
        for (const { check } of checks) check.pending--;
    }
}

const validExtra = (entry: Unlinked) => !!entry && typeof entry === 'object' && !Array.isArray(entry);

// 编辑器只关心正在看的这张卡，菜单只需知道是否有记录。打开清单时才展开全部资料。
export function hasPendingExtras(ctx: Context, id?: string) {
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs?.unlinked) return false;
    if (id !== undefined) return Object.prototype.propertyIsEnumerable.call(prefs.unlinked, id) &&
        waiting(prefs, id).some(validExtra);
    return Object.keys(prefs.unlinked).some(key => waiting(prefs, key).some(validExtra));
}

export function pendingExtras(ctx: Context) {
    const prefs = ctx.extensionSettings?.personaManager;
    const rows: { id: string; entry: Unlinked }[] = [];
    if (prefs?.unlinked) for (const id of Object.keys(prefs.unlinked)) {
        for (const entry of waiting(prefs, id)) if (validExtra(entry)) rows.push({ id, entry });
    }
    return rows;
}

// 只有收到明确的原生删除或创建事件才沿用原版清理行为。停用期间错过的事件不能靠猜。
function drop(prefs: Prefs, id: string) {
    if (prefs.cardInfo) delete prefs.cardInfo[id];
    if (prefs.illustrations) delete prefs.illustrations[id];
    if (prefs.owners) delete prefs.owners[id];
    if (prefs.ownerNames) delete prefs.ownerNames[id];
}
// 原版先删人设，再等聊天解锁保存。只记本页在这段空档中移入队列的那份资料。
const detached = new WeakSet<Unlinked>();
function removeWaiting(prefs: Prefs, id: string, rows: Unlinked[], index: number) {
    rows.splice(index, 1);
    if (!rows.length) delete prefs.unlinked![id];
}
export function clearExtras(ctx: Context, id: string, mode: 'delete' | 'create' | 'copy' = 'delete') {
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs) return;
    let changed = false;
    if (prefs.restoreReview && Object.hasOwn(prefs.restoreReview, id) &&
        (mode === 'create' || !Object.hasOwn(ctx.powerUserSettings.personas, id))) {
        delete prefs.restoreReview[id];
        changed = true;
    }
    if (mode === 'delete') {
        const pending = own(prefs.unlinked, id);
        if (Array.isArray(pending)) {
            const index = pending.findIndex(row => detached.has(row));
            if (index !== -1) {
                removeWaiting(prefs, id, pending, index);
                changed = true;
            }
        }
    }
    // 迟到的删除、复制事件不能清理刚恢复、手动关联或已编辑过的同 ID 记录。
    const token = owner(prefs, id);
    const live = token && token === nativeMark(own(ctx.powerUserSettings?.persona_descriptions, id))
        && Object.hasOwn(ctx.powerUserSettings.personas, id);
    if (mode === 'create' || !live) {
        const favorites = Array.isArray(prefs.favorites) ? prefs.favorites : [];
        const starred = favorites.includes(id);
        if (starred) prefs.favorites = favorites.filter(item => item !== id);
        if (starred || hasFields(prefs, id) || token) {
            drop(prefs, id);
            changed = true;
        }
    }
    if (changed) ctx.saveSettingsDebounced();
}

function reattach(prefs: Prefs, starred: Set<string>, source: string, entry: Unlinked, id: string, name: string | undefined, details: Details, token?: string) {
    stamp(prefs, id, name, details, token);
    if (Object.hasOwn(entry, 'cardInfo')) put(prefs.cardInfo ??= {}, id, entry.cardInfo!);
    if (Object.hasOwn(entry, 'illustration')) put(prefs.illustrations ??= {}, id, entry.illustration!);
    if (entry.favorite === true) starred.add(id);
    const rows = waiting(prefs, source);
    removeWaiting(prefs, source, rows, rows.indexOf(entry));
}

// 同一张卡的各字段一起移动，不另存正文、图片或标签副本。用户确认时再查一次，以免覆盖刚保存的新资料。
export function recoverExtras(ctx: Context, source: string, entry: Unlinked, id: string) {
    verifyOwner(ctx, id);
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs || !waiting(prefs, source).includes(entry) || !Object.hasOwn(ctx.powerUserSettings.personas, id) ||
        typeof ctx.saveSettingsDebounced !== 'function') throw new Error('staleAction');
    if (hasFields(prefs, id)) throw new Error('extrasOccupied');
    const details = ensureDescription(ctx, id, 'extrasPending');
    const starred = new Set(Array.isArray(prefs.favorites) ? prefs.favorites : []);
    reattach(prefs, starred, source, entry, id, own(ctx.powerUserSettings.personas, id), details);
    if (entry.favorite) prefs.favorites = [...starred];
    ctx.saveSettingsDebounced();
}

// 单张读取的常见路径只查两个短标记，避免每个头像都遍历一次收藏夹。
export function verifyOwner(ctx: Context, id: string) {
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs || !ctx.powerUserSettings?.persona_descriptions) return;
    const token = owner(prefs, id);
    const details = own(ctx.powerUserSettings.persona_descriptions, id), mark = nativeMark(details);
    if (token && token === mark && details && Object.hasOwn(ctx.powerUserSettings.personas, id) &&
        !differentOwner(prefs, id, ctx.powerUserSettings, details)) return;
    if (!token) {
        if (id !== stock && !mark) return;
        if (!hasFields(prefs, id) && !(mark && own(prefs.unlinked, id)) &&
            !(Array.isArray(prefs.favorites) && prefs.favorites.includes(id))) return;
    }
    reconcileOwners(ctx, [id], 'verify');
}

export function reconcileOwners(ctx: Context, changed?: string[], mode: 'startup' | 'verify' | 'write' = 'startup') {
    const prefs: Prefs | undefined = ctx.extensionSettings?.personaManager;
    const host = ctx.powerUserSettings;
    if (!prefs || !host?.personas || !host.persona_descriptions) return;
    const favorites = Array.isArray(prefs.favorites) ? prefs.favorites : [];
    const ids = changed ?? new Set([...Object.keys(prefs.owners ?? {}), ...Object.keys(prefs.cardInfo ?? {}),
        ...Object.keys(prefs.illustrations ?? {}), ...Object.keys(prefs.unlinked ?? {}), ...favorites]);
    // 卡片已有注释或立绘时不必查收藏。单卡核对最多查一次，批量核对才按需建索引。
    let starred: Set<string> | undefined;
    const stars = () => starred ??= new Set(favorites);
    const isFavorite = changed?.length === 1 ? (id: string) => favorites.includes(id) : (id: string) => stars().has(id);
    let changedStars = false;
    for (const id of ids) {
        if (typeof id !== 'string') continue;
        const exists = Object.hasOwn(host.personas, id);
        const details = exists ? own(host.persona_descriptions, id) : undefined;
        const mark = nativeMark(details), token = owner(prefs, id);
        const review = prefs.restoreReview && needsReview(prefs, id, details);
        if (hasFields(prefs, id) || isFavorite(id)) {
            // 老版未标记的普通头像仍按原有 ID 迁移。出厂 ID 由各账号共用，先由用户核对。
            const uncertain = token ? token !== mark || (details && differentOwner(prefs, id, host, details)) : mode !== 'write' &&
                (id === stock || !!mark || (mode === 'startup' && !writable(details)));
            if (!uncertain) {
                if (writable(details)) {
                    if (!token && mode !== 'verify') stamp(prefs, id, host.personas[id], details);
                    else if (token && trusted.get(details) !== id) rememberName(prefs, id, host.personas[id], details);
                }
                continue;
            }
            const entry: Unlinked = {};
            if (token) {
                entry.token = token;
                const known = own(prefs.ownerNames, id);
                if (typeof known === 'string' && known) entry.ownerName = known;
            }
            if (!exists && mode === 'verify') detached.add(entry);
            if (stars().delete(id)) {
                entry.favorite = true;
                changedStars = true;
            }
            if (Object.hasOwn(prefs.cardInfo ?? {}, id)) entry.cardInfo = prefs.cardInfo![id]!;
            if (Object.hasOwn(prefs.illustrations ?? {}, id)) entry.illustration = prefs.illustrations![id]!;
            const rows = waiting(prefs, id);
            rows.push(entry);
            if (!prefs.unlinked || typeof prefs.unlinked !== 'object' || Array.isArray(prefs.unlinked)) prefs.unlinked = {};
            put(prefs.unlinked, id, rows);
            drop(prefs, id);
        } else if (token) {
            delete prefs.owners![id];
            if (prefs.ownerNames) delete prefs.ownerNames[id];
            if (mode === 'write' && token === mark && writable(details)) delete details.pmxIdentity;
        }
        // 这一轮已有结果，别把同 ID 的另一轮恢复或后续正常改名当作文件重叠。
        if (!prefs.unlinked) continue;
        const queued = waiting(prefs, id);
        if (!queued.length) continue;
        if ((details && !restoreInProgress(restoreFile())) || mode === 'startup') for (const row of queued) {
            if (restoreChecks.get(row)?.pending) continue;
            restoreChecks.delete(row);
        }
        // 先重启、再恢复自己备份时，只有同 ID 同标记才能自动找回。无标记绝不自动认领。
        if (!mark || !details) continue;
        const matching = queued.find(row => row?.token === mark && !restoreChecks.get(row)?.pending);
        if (!matching || matching.restoreName === null) continue;
        if (matching.restoreConflict || (matching.restoreName !== undefined && matching.restoreName !== host.personas[id]) ||
            (matching.ownerName !== undefined && matching.ownerName !== host.personas[id])) {
            matching.restoreConflict = true;
            flagReview(prefs, id);
            delete matching.restoreName;
            continue;
        }
        if (review) continue;
        reattach(prefs, stars(), id, matching, id, host.personas[id], details, mark);
        if (matching.favorite) changedStars = true;
    }
    if (changedStars) prefs.favorites = [...stars()];
}

function contact(ctx: Context): Connection | undefined {
    if (ctx.groupId) return { type: 'group', id: ctx.groupId };
    const avatar = ctx.characterId != null ? ctx.characters?.[ctx.characterId]?.avatar : null;
    if (avatar) return { type: 'character', id: avatar };
}
export function connectionTarget(ctx: Context) {
    const target = contact(ctx);
    return target ? (target.type === 'group' ? 'g:' : 'c:') + target.id : '';
}
export function chatTarget(ctx: Context) {
    const contact = connectionTarget(ctx), chat = ctx.getCurrentChatId?.();
    return contact && chat ? JSON.stringify([contact, chat]) : '';
}

// 菜单、保存和使用都可能要等回执。聊天名相同也要认原来的对象、元数据和锁。
export function stillSameChat(ctx = api()): () => boolean {
    const target = chatTarget(ctx), metadata = ctx.chatMetadata, lock = metadata?.persona;
    return () => {
        const live = api();
        return live.chatMetadata === metadata && live.chatMetadata?.persona === lock && chatTarget(live) === target;
    };
}

function connections(settings: Settings, id: string): Connection[] {
    const records = settings.persona_descriptions;
    if (!Object.hasOwn(settings.personas ?? {}, id) || !Object.hasOwn(records ?? {}, id)) return [];
    const links = records[id]?.connections;
    return Array.isArray(links) ? links : [];
}

const linksTo = (target: Connection) => (link: Connection) => link?.type === target.type && link.id === target.id;

// 原生加载器按描述记录的顺序取关联，恢复备份后它和姓名表的顺序可能不同。
export function connectedIds(ctx: Context, limit = Infinity): string[] {
    const target = contact(ctx), settings = ctx.powerUserSettings;
    if (!target) return [];
    const records = settings.persona_descriptions, people = settings.personas;
    if (!records || !people) return [];
    const matches = linksTo(target);
    const linked: string[] = [];
    for (const id of Object.keys(records)) {
        const links = records[id]?.connections;
        if (!Array.isArray(links) || !links.length || !Object.hasOwn(people, id) || !links.some(matches)) continue;
        linked.push(id);
        if (linked.length === limit) break;
    }
    return linked;
}

function selectionFor(ctx: Context, prior?: string[]) {
    if (!ctx.chatMetadata) return;
    if (Object.hasOwn(ctx.chatMetadata, 'persona')) {
        return typeof ctx.chatMetadata.persona === 'string' ? ctx.chatMetadata.persona : undefined;
    }
    const settings = ctx.powerUserSettings;
    // 等待翻译时仍有这两个候选就无需重读名单。有一个失效时，第三张卡可能补上它。
    if (prior) {
        const target = contact(ctx);
        if (!target || !settings.persona_allow_multi_connections) return;
        const matches = linksTo(target);
        if (prior.every(id => connections(settings, id).some(matches))) return prior;
    }
    // 第二个匹配就足以排除自动切换。只有关联菜单需要完整、有序的名单。
    const linked = connectedIds(ctx, 2);
    if (linked.length > 1) return settings.persona_allow_multi_connections ? linked : undefined;
    return linked[0] ?? (typeof settings.default_persona === 'string' ? settings.default_persona : undefined);
}

const valid = (link: Connection) => (link?.type === 'character' || link?.type === 'group') &&
    typeof link.id === 'string' && !!link.id.trim();
const key = (link: Connection) => link.type + ':' + link.id;

// 恢复 JSON 时，原版可能为同一对象留下多个独占关联。只报告冲突，保留原本的选择顺序。
export function connectionConflicts(id: string, settings: Settings): Connection[] {
    if (settings.persona_allow_multi_connections) return [];
    const mine = new Map<string, Connection>();
    for (const link of connections(settings, id)) if (valid(link)) mine.set(key(link), link);
    if (!mine.size) return [];
    const conflicts = new Set<string>();
    for (const other of Object.keys(settings.personas)) {
        if (other === id) continue;
        for (const link of connections(settings, other)) {
            if (!valid(link)) continue;
            const target = key(link);
            if (mine.has(target)) conflicts.add(target);
        }
        if (conflicts.size === mine.size) break;
    }
    return [...mine].filter(([target]) => conflicts.has(target)).map(([, { type, id }]) => ({ type, id }));
}

function renameCharacter(ctx: Context, from: string, to: string) {
    if (typeof ctx.saveSettingsDebounced !== 'function') return;
    const settings = ctx.powerUserSettings;
    let changed = false;
    for (const id of Object.keys(settings?.personas ?? {})) {
        const links = connections(settings, id);
        const old = links.find(link => link?.type === 'character' && link.id === from);
        if (!old) continue;
        // 只合并同一人设下的这个目标。优先保留现有新 ID 的记录和附加属性，不触碰别人的关联。
        const moved = links.find(link => link?.type === 'character' && link.id === to) ?? { ...old, id: to };
        const next: Connection[] = [];
        let added = false;
        for (const link of links) {
            if (link?.type !== 'character' || (link.id !== from && link.id !== to)) next.push(link);
            else if (!added) { next.push(moved); added = true; }
        }
        settings.persona_descriptions[id]!.connections = next;
        changed = true;
    }
    if (changed) ctx.saveSettingsDebounced();
}

function snapshot(ctx: Context) {
    const target = chatTarget(ctx);
    if (!target) return;
    return { target, name: ctx.getCurrentChatId(), metadata: ctx.chatMetadata };
}

type Selection = {
    chat: NonNullable<ReturnType<typeof snapshot>>;
    id: string;
    displayName: Context['name1'];
    confirmed: string | undefined;
    control: AbortController;
};
type Request = { connection?: Connection; personas: string[]; selected?: string | null };
type Picker = (title: string, message: string, ids: string[], options: {
    highlightPersonas: boolean; targetedChar: Connection;
}) => Promise<string | null>;
// 仍用酒馆自己的选择器、语言和候选。先让第三方扩展回答，只有原本会弹出的那一次才调用。
async function askNative(request: Request, current: () => boolean) {
    const { t } = api() as Context & { t?: (strings: TemplateStringsArray) => string };
    if (!t || !request.connection) return;
    const { personaModule } = await import('./host.js');
    const { askForPersonaSelection }: { askForPersonaSelection?: Picker } = await personaModule();
    if (!askForPersonaSelection || !current() || request.selected !== undefined) return;
    request.selected = await askForPersonaSelection(t`Select Persona`,
        t`Multiple personas are connected to this character.\nSelect a persona to use for this chat.`,
        request.personas, { highlightPersonas: true, targetedChar: request.connection });
}
const pending = new WeakMap<Context['eventSource'], Selection>();
const loadingChats = new WeakMap<Context['eventSource'], Map<string, number>>();
// CHAT_CHANGED 开始时酒馆已复制监听列表。中途打开的卡册借用已有监听器，等原版查完头像。
const chatReady = new WeakMap<Context['eventSource'], (ctx: Context) => void>();
export function onChatReady(events: Context['eventSource'], signal: AbortSignal, callback: (ctx: Context) => void) {
    if (!events || signal.aborted) return;
    chatReady.set(events, callback);
    signal.addEventListener('abort', () => {
        if (chatReady.get(events) === callback) chatReady.delete(events);
    }, { once: true });
}

export const selectionPending = () => pending.has(api().eventSource);
export function chatLoading() {
    const ctx = api();
    return !!loadingChats.get(ctx.eventSource)?.has(ctx.getCurrentChatId?.() ?? '');
}

type Warn = (stillCurrent: () => boolean) => void;
export function watchConnections(warnMultiple?: Warn, warnStale?: Warn, warnSwitch?: Warn): () => void {
    const ctx = api(), { eventTypes: types, eventSource: events } = ctx;
    pruneRestore(ctx, true);
    reconcileOwners(ctx);
    if (!events?.on || !events.removeListener || !types) return () => {};
    const listeners: [string, Listener][] = [];
    function listen(event: string | undefined, action: Listener) {
        if (!event) return;
        events.on(event, action);
        listeners.push([event, action]);
    }
    let stopped = false;
    let previous = snapshot(ctx);
    // 发出 persona-set 后，取消头像核对也撤不回酒馆正在重绘的开场白。
    let applying: { task: Selection; avatar: string } | undefined;
    let selectionRevision = 0, navigation = 0;
    function cancel() {
        pending.get(events)?.control.abort();
        pending.delete(events);
    }

    listen(types.CHARACTER_RENAMED, (from, to) => {
        if (stopped || typeof from !== 'string' || typeof to !== 'string' || !from.trim() || !to.trim() || from === to) return;
        // 原版先发改名事件，再重读角色列表和当前聊天。这个重载仍属于同一个角色。
        cancel();
        previous = undefined;
        renameCharacter(api(), from, to);
    });

    function onSelection() {
        if (stopped) return;
        ++selectionRevision;
        cancel();
        previous = snapshot(api());
    }
    // 原版可能先等聊天锁保存完成才发删除通知。就绪时记下头像，期间不把第一张同名卡当成接替者。
    const settings = ctx.powerUserSettings;
    listen(types.SETTINGS_UPDATED, () => { if (!stopped) pruneRestore(api()); });
    const onEdit = (event: unknown) => {
        if (stopped) return;
        const id = typeof event === 'string' ? event : (event as { avatarId?: unknown } | null)?.avatarId;
        if (typeof id !== 'string') return;
        restores.get(settings)?.slots.delete(id);
        const prefs = api().extensionSettings?.personaManager;
        const details = own(settings.persona_descriptions, id);
        if (prefs && details && trusted.get(details) === id && nativeMark(details) && owner(prefs, id) === nativeMark(details)) {
            rememberName(prefs, id, own(settings.personas, id), details);
        }
    };
    listen(types.PERSONA_UPDATED, onEdit);
    listen(types.PERSONA_RENAMED, onEdit);
    listen(types.PERSONA_CREATED, onEdit);
    if (settings && types.PERSONA_DELETED && types.PERSONA_CHANGED) {
        selected.set(settings, { id: '' });
        if (Object.keys(settings.personas ?? {}).length) {
            void readAvatar(ctx).then(id => {
                if (stopped || selectedAvatar(settings) || !id) return;
                trackSelection(settings, id);
                // 尚未切换就刷新了页面。只暂停同步，等用户决定是否重新应用卡片。
                if (typeof settings.persona_description === 'string' && !matchesInjection(settings, id)) {
                    unconfirmedSelection.add(settings);
                }
            }).catch(() => {}); // 读不到初始头像时，删除后等下一次真实选择。
        }
        listen(types.PERSONA_DELETED, data => {
            if (stopped || !data || typeof data !== 'object' || !('avatarId' in data) || !data.avatarId) return;
            const id = selectedAvatar(settings);
            if (typeof data.avatarId === 'string') restores.get(settings)?.slots.delete(data.avatarId);
            // 同 ID 已经过一次真实切换时，旧通知不能再撤销新身份。
            if (!id || (id === data.avatarId && !matchesSelection(id, settings))) unconfirmedSelection.add(settings);
        });
    }
    listen(types.PERSONA_CHANGED, id => {
        if (stopped) return;
        const live = api();
        const placeholder = typeof id === 'string' && releasePlaceholder(live, id);
        const confirmed = selectedAvatar(live.powerUserSettings) === id;
        confirmSelection(live.powerUserSettings, id);
        if (placeholder) unconfirmedSelection.add(live.powerUserSettings);
        if (applying && typeof id === 'string') {
            // 重绘结束时原版广播的是当时的头像，中途手选后可能再广播一次。重选同一头像不发事件，
            // 但管理器会直接确认它，和进入当前聊天时的记录比较即可分辨这次重选。
            const { chat } = applying.task;
            const next = pending.get(events);
            const reselected = confirmed && next && next !== applying.task && next.confirmed !== id;
            if (applying.avatar === id && !reselected &&
                (chat.metadata !== live.chatMetadata || chat.target !== chatTarget(live))) return;
            applying.avatar = id;
        }
        onSelection();
    });
    listen(types.PERSONA_LOCK_CHANGED, change => {
        // 默认身份或角色关联改变后，若聊天锁仍指向同一候选，就让校验继续。
        if (change && typeof change === 'object' && 'type' in change &&
            (change.type === 'default' || change.type === 'character')) {
            const task = pending.get(events);
            if (!task || selectionFor(api()) === task.id) return;
        }
        onSelection();
    });
    // 原版只在等待后复查聊天名。记录提问时的对象、锁及轮次，离开后再回到同一聊天也会失效。
    const questions = new WeakMap<object, { current: () => boolean; name: string | undefined }>();
    const requested = types.PERSONA_SELECTION_REQUESTED;
    function beginChoice(data: unknown) {
        if (stopped) return;
        onSelection();
        if (!data || typeof data !== 'object' || !Array.isArray((data as Request).personas)) return;
        const { connection } = data as Request, live = api();
        const same = stillSameChat(live), revision = selectionRevision, visit = navigation, target = contact(live);
        const correct = !connection || (!!target && valid(connection) && key(connection) === key(target));
        questions.set(data, {
            name: live.getCurrentChatId?.(),
            current: () => correct && revision === selectionRevision && navigation === visit && same(),
        });
    }
    async function finishChoice(data: unknown) {
        if (stopped || !data || typeof data !== 'object') return;
        const question = questions.get(data);
        if (!question) return;
        const { current, name } = question;
        const request = data as Request;
        if (current() && request.selected === undefined && loading.has(api().getCurrentChatId?.() ?? '') &&
            request.personas.length > 1 && request.personas.every(id => typeof id === 'string')) {
            try { await askNative(request, () => !stopped && current()); }
            catch { /* 旧版没有导出选择器时让原生流程继续。 */ }
        }
        if (stopped || current()) return;
        // null 表示放弃这次选择。若酒馆还会回退到默认卡且新选择也在候选中，沿用已确认的新选择。
        const live = api(), settings = live.powerUserSettings, active = selectedAvatar(settings);
        request.selected = active && settings.default_persona && request.personas.includes(active) &&
            (!settings.persona_auto_lock || live.chatMetadata?.persona === active) && matchesSelection(active, settings) ? active : null;
        // 1.20.2 不支持“取消且不用默认人设”。不能替已离开的聊天作答，也不能覆盖用户随后手选的身份。
        if (request.selected === null && settings.default_persona && name && name === live.getCurrentChatId?.() &&
            (settings.default_persona !== active || (settings.persona_auto_lock && !live.chatMetadata?.persona))) {
            const target = chatTarget(live), visit = navigation;
            warnStale?.(() => !stopped && visit === navigation && target === chatTarget(api()));
        }
    }
    listen(requested, beginChoice);
    listen(requested, finishChoice);

    // 1.20.1 按顺序等待 CHAT_CHANGED 监听器。原生加载器等头像时，新消息已经可见，
    // 但当前人设可能仍属于上一段聊天。只在这段交接期间挡住同步，保留用户手选临时身份的能力。
    const loading = new Map<string, number>();
    if (types.CHAT_CHANGED && events.makeFirst) {
        const begin = (name: unknown) => {
            if (stopped) return;
            ++navigation;
            // 酒馆按事件开始时的监听顺序逐一等待。只移动本扩展自己的首尾监听，兼容后来加载的扩展。
            if (requested) {
                events.makeFirst?.(requested, beginChoice);
                events.removeListener(requested, finishChoice);
                events.on(requested, finishChoice);
            }
            if (typeof name === 'string' && name) loading.set(name, (loading.get(name) ?? 0) + 1);
        };
        loadingChats.set(events, loading);
        events.makeFirst(types.CHAT_CHANGED, begin);
        listeners.push([types.CHAT_CHANGED, begin]);
    }
    // 原生人设加载器只按聊天名去重。同名事件也可能嵌套，后一次完成不能提前解除前一次的保护。
    listen(types.CHAT_CHANGED, async name => {
        if (stopped) return;
        if (typeof name === 'string' && loading.has(name)) {
            const count = loading.get(name)!;
            if (count === 1) loading.delete(name);
            else loading.set(name, count - 1);
        }
        const before = previous, host = api(), now = snapshot(host);
        // 旧聊天等头像时，新聊天可能已经就绪。迟到的回执只结清自己的等待，不能打断当前校验。
        if (now && now.name !== name) return;
        // 换了对象却仍挂着旧元数据时，这一帧也不能作为下次同名切换的依据。
        if (!now || (before && now.target !== before.target && now.metadata === before.metadata)) {
            previous = undefined;
            cancel();
            return;
        }
        previous = now;
        chatReady.get(events)?.(host);
        const running = pending.get(events);
        // 原版重载同一聊天时会换掉元数据对象。只在正式重载事件后接续同一候选的校验。
        if (running && running.chat.target === now.target && selectionFor(host) === running.id) {
            running.chat = now;
            return;
        }
        cancel();
        if (!before || before.name !== name || before.target === now.target) return;
        const choice = selectionFor(host);
        // 原生选择或手选会提前更新 previous。等译文时同一聊天可能重载，换人或出现新选择才撤销提醒。
        if (Array.isArray(choice)) {
            const revision = ++selectionRevision;
            warnMultiple?.(() => {
                if (stopped || revision !== selectionRevision || previous?.target !== now.target) return false;
                const live = api();
                return live.chatMetadata === previous.metadata && chatTarget(live) === now.target &&
                    Array.isArray(selectionFor(live, choice));
            });
            return;
        }
        const id = choice;
        if (!id || id !== id.trim()) return;
        const task = {
            chat: now, id, displayName: host.name1, confirmed: selectedAvatar(host.powerUserSettings), control: new AbortController(),
        };
        pending.set(events, task);
        // 原版可能在 persona-set 内重载聊天。让 CHAT_CHANGED 正常结束，等开场白完成再核对最新目标。
        if (applying?.task.chat.name !== name) await apply(task);
        else if (applying && applying.avatar !== id) {
            // 酒馆在这里已经允许发言。仅当旧开场确实挡住另一身份时提醒，避免迟到的译文误报。
            warnSwitch?.(() => !!applying && pending.get(events) === task && applying.avatar !== id &&
                task.chat.metadata === api().chatMetadata && task.chat.target === chatTarget(api()));
        }
    });

    async function apply(task: Selection) {
        const { id } = task;
        const stillCurrent = () => {
            if (task.control.signal.aborted || stopped) return false;
            const live = api();
            // 临时改名不发 PERSONA_CHANGED，也要让出这次自动切换。
            return live.name1 === task.displayName && live.chatMetadata === task.chat.metadata && chatTarget(live) === task.chat.target &&
                selectionFor(live) === id && Object.hasOwn(live.powerUserSettings.personas, id);
        };
        try {
            const { getItem, canActivate, current, activate, links, toggleLock } = await import('./host.js');
            if (!stillCurrent()) return;
            const item = getItem(id);
            if (!item || !canActivate(item)) return;
            const active = await current();
            const needsLock = () => {
                const live = api();
                return stillCurrent() && !!live.powerUserSettings.persona_auto_lock && !live.chatMetadata?.persona &&
                    matchesSelection(id, live.powerUserSettings);
            };
            if (!active || !stillCurrent() || (active === id && !needsLock())) return;
            guardRestore(api(), id);
            // persona-get 只查设置。和原生加载器一样核对实际头像列表，缺图时不创建也不解锁。
            const response = await fetch('/api/avatars/get', {
                method: 'POST', headers: api().getRequestHeaders(), mode: 'same-origin', redirect: 'error',
                signal: AbortSignal.any([task.control.signal, AbortSignal.timeout(5000)]),
            });
            if (!response.ok || !stillCurrent()) return;
            const avatars: unknown = await response.json();
            if (!Array.isArray(avatars) || !avatars.includes(id) || !stillCurrent()) return;
            if (active === id) {
                if (needsLock()) await toggleLock(id, 'chat', links(id, api(), false), needsLock);
            } else if (await current() === active && stillCurrent()) {
                await activate(id, () => {
                    // 要等最后一次 persona-get 通过。更早的校验仍能被下一次切换直接取消。
                    if (!stillCurrent()) return false;
                    applying = { task, avatar: id };
                    return true;
                });
            }
        } catch { /* 校验中断或原生命令失败时，不再尝试按名字切换。 */ }
        finally {
            if (pending.get(events) === task) pending.delete(events);
            if (applying?.task === task) {
                applying = undefined;
                const next = pending.get(events);
                if (next && next.chat.name === task.chat.name) await apply(next);
            }
        }
    }

    return () => {
        if (stopped) return;
        stopped = true;
        applying = undefined;
        selected.delete(settings);
        restores.delete(settings);
        if (loadingChats.get(events) === loading) loadingChats.delete(events);
        cancel();
        previous = undefined;
        for (const [event, action] of listeners) events.removeListener(event, action);
        listeners.length = 0;
    };
}
