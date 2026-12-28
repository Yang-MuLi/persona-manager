import type { Unlinked } from './host.js';

// 监听改名和切换只用酒馆上下文。真正需要核对身份时才加载读写人设的模块。
const api = () => window.SillyTavern.getContext();

type Context = ReturnType<typeof api>;
type Settings = Context['powerUserSettings'];
type Connection = { type: 'character' | 'group'; id: string };
type Listener = (first?: unknown, second?: string) => void;

// 删除中断时，原版查询可能回退到第一条记录。等实际切换事件后再信任当前身份。
export const unconfirmedSelection = new WeakSet<Settings>();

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
function stamp(prefs: Prefs, id: string, details: Details, token?: string) {
    const mark = token ?? Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
    if (!prefs.owners || typeof prefs.owners !== 'object' || Array.isArray(prefs.owners)) prefs.owners = {};
    if (!token) details.pmxIdentity = mark;
    put(prefs.owners, id, mark);
}
function owner(prefs: Prefs, id: string) {
    const token = own(prefs.owners, id);
    return typeof token === 'string' && token ? token : undefined;
}
function nativeMark(details?: Details) {
    return details && Object.hasOwn(details, 'pmxIdentity') && typeof details.pmxIdentity === 'string'
        ? details.pmxIdentity : undefined;
}
const hasFields = (prefs: Prefs, id: string) => Object.hasOwn(prefs.cardInfo ?? {}, id) || Object.hasOwn(prefs.illustrations ?? {}, id);
const writable = (details?: Details): details is Details =>
    !!details && typeof details === 'object' && !Array.isArray(details) && Object.isExtensible(details);

// 旧 JSON 可能只有姓名。只在明确写入时补齐这一张，默认值与酒馆 1.20.1 切换人设时一致。
export function ensureDescription(ctx: Context, id: string): Details {
    const { personas, persona_descriptions: rows } = ctx.powerUserSettings;
    if (!Object.hasOwn(personas, id)) throw new Error('missing');
    const details = own(rows, id);
    if (writable(details)) return details;
    if (details != null || !rows || !Object.isExtensible(rows)) throw new Error('invalidProfile');
    const blank: Details = { description: '', position: 0, depth: 2, role: 0, lorebook: '', connections: [], title: '' };
    put(rows, id, blank);
    return blank;
}

function waiting(prefs: Prefs, id: string) {
    const rows = own(prefs.unlinked, id);
    return Array.isArray(rows) ? rows : [];
}

export function pendingExtras(ctx: Context) {
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs) return [];
    return Object.keys(prefs.unlinked ?? {}).flatMap(id => waiting(prefs, id)
        .filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry))
        .map(entry => ({ id, entry })));
}

// 只有收到明确的原生删除或创建事件才沿用原版清理行为。停用期间错过的事件不能靠猜。
function drop(prefs: Prefs, id: string) {
    if (prefs.cardInfo) delete prefs.cardInfo[id];
    if (prefs.illustrations) delete prefs.illustrations[id];
    if (prefs.owners) delete prefs.owners[id];
}
export function clearExtras(ctx: Context, id: string) {
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs) return;
    const favorites = Array.isArray(prefs.favorites) ? prefs.favorites : [];
    const starred = favorites.includes(id);
    if (!starred && !hasFields(prefs, id) && !owner(prefs, id)) return;
    if (starred) prefs.favorites = favorites.filter(item => item !== id);
    drop(prefs, id);
    ctx.saveSettingsDebounced();
}

function reattach(prefs: Prefs, starred: Set<string>, source: string, entry: Unlinked, id: string, details: Details, token?: string) {
    stamp(prefs, id, details, token);
    if (Object.hasOwn(entry, 'cardInfo')) put(prefs.cardInfo ??= {}, id, entry.cardInfo!);
    if (Object.hasOwn(entry, 'illustration')) put(prefs.illustrations ??= {}, id, entry.illustration!);
    if (entry.favorite === true) starred.add(id);
    const rows = waiting(prefs, source);
    rows.splice(rows.indexOf(entry), 1);
    if (!rows.length) delete prefs.unlinked![source];
}

// 同一张卡的各字段一起移动，不另存正文、图片或标签副本。用户确认时再查一次，以免覆盖刚保存的新资料。
export function recoverExtras(ctx: Context, source: string, entry: Unlinked, id: string) {
    verifyOwner(ctx, id);
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs || !waiting(prefs, source).includes(entry) || !Object.hasOwn(ctx.powerUserSettings.personas, id) ||
        typeof ctx.saveSettingsDebounced !== 'function') throw new Error('staleAction');
    if (hasFields(prefs, id)) throw new Error('extrasOccupied');
    const details = ensureDescription(ctx, id);
    const starred = new Set(Array.isArray(prefs.favorites) ? prefs.favorites : []);
    reattach(prefs, starred, source, entry, id, details);
    if (entry.favorite) prefs.favorites = [...starred];
    ctx.saveSettingsDebounced();
}

// 单张读取的常见路径只查两个短标记，避免每个头像都遍历一次收藏夹。
export function verifyOwner(ctx: Context, id: string) {
    const prefs = ctx.extensionSettings?.personaManager;
    if (!prefs || !ctx.powerUserSettings?.persona_descriptions) return;
    const token = owner(prefs, id);
    const mark = nativeMark(own(ctx.powerUserSettings.persona_descriptions, id));
    if (token && token === mark && Object.hasOwn(ctx.powerUserSettings.personas, id)) return;
    if (!token) {
        if (id !== stock && !mark) return;
        if (!hasFields(prefs, id) && !(mark && own(prefs.unlinked, id)) &&
            !(Array.isArray(prefs.favorites) && prefs.favorites.includes(id))) return;
    }
    reconcileOwners(ctx, [id], 'verify');
}

export function reconcileOwners(ctx: Context, changed?: string[], mode: 'startup' | 'verify' | 'write' = 'startup') {
    const prefs = ctx.extensionSettings?.personaManager;
    const host = ctx.powerUserSettings;
    if (!prefs || !host?.personas || !host.persona_descriptions) return;
    const favorites = Array.isArray(prefs.favorites) ? prefs.favorites : [];
    const ids = changed ?? new Set([...Object.keys(prefs.owners ?? {}), ...Object.keys(prefs.cardInfo ?? {}),
        ...Object.keys(prefs.illustrations ?? {}), ...Object.keys(prefs.unlinked ?? {}), ...favorites]);
    const starred = new Set(favorites);
    let changedStars = false;
    for (const id of ids) {
        if (typeof id !== 'string') continue;
        const exists = Object.hasOwn(host.personas, id);
        const details = exists ? own(host.persona_descriptions, id) : undefined;
        const mark = nativeMark(details), token = owner(prefs, id);
        if (starred.has(id) || hasFields(prefs, id)) {
            // 老版未标记的普通头像仍按原有 ID 迁移。出厂 ID 由各账号共用，先由用户核对。
            const uncertain = token ? token !== mark : mode !== 'write' &&
                (id === stock || !!mark || (mode === 'startup' && !writable(details)));
            if (!uncertain) {
                if (!token && mode !== 'verify' && writable(details)) stamp(prefs, id, details);
                continue;
            }
            const entry: Unlinked = {};
            if (token) entry.token = token;
            if (starred.has(id)) entry.favorite = true;
            if (Object.hasOwn(prefs.cardInfo ?? {}, id)) entry.cardInfo = prefs.cardInfo![id]!;
            if (Object.hasOwn(prefs.illustrations ?? {}, id)) entry.illustration = prefs.illustrations![id]!;
            const rows = waiting(prefs, id);
            rows.push(entry);
            if (!prefs.unlinked || typeof prefs.unlinked !== 'object' || Array.isArray(prefs.unlinked)) prefs.unlinked = {};
            put(prefs.unlinked, id, rows);
            drop(prefs, id);
            if (starred.delete(id)) changedStars = true;
        } else if (token) {
            delete prefs.owners![id];
            if (mode === 'write' && token === mark && writable(details)) delete details.pmxIdentity;
        }
        // 先重启、再恢复自己备份时，只有同 ID 同标记才能自动找回。无标记绝不自动认领。
        if (!mark || !details) continue;
        const matching = waiting(prefs, id).find(row => row?.token === mark);
        if (!matching) continue;
        reattach(prefs, starred, id, matching, id, details, mark);
        if (matching.favorite) changedStars = true;
    }
    if (changedStars) prefs.favorites = [...starred];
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

// 原生加载器按描述记录的顺序取关联，恢复备份后它和姓名表的顺序可能不同。
export function connectedIds(ctx: Context): string[] {
    const target = contact(ctx), settings = ctx.powerUserSettings;
    if (!target) return [];
    const records = settings.persona_descriptions, people = settings.personas;
    if (!records || !people) return [];
    const matches = (link: Connection) => link?.type === target.type && link.id === target.id;
    return Object.keys(records).filter(id => {
        const links = records[id]?.connections;
        return Array.isArray(links) && Object.hasOwn(people, id) && links.some(matches);
    });
}

function selectionId(ctx: Context) {
    if (!ctx.chatMetadata) return;
    if (Object.hasOwn(ctx.chatMetadata, 'persona')) return ctx.chatMetadata.persona;
    const linked = connectedIds(ctx);
    // 多个候选交还酒馆选择；保留恢复出来的冲突，不替用户挑第一张。
    if (linked.length > 1) return;
    return linked[0] ?? ctx.powerUserSettings.default_persona;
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

type Selection = { chat: NonNullable<ReturnType<typeof snapshot>>; id: string; control: AbortController };
const pending = new WeakMap<Context['eventSource'], Selection>();
export const selectionPending = () => pending.has(api().eventSource);

export function watchConnections(): () => void {
    const ctx = api(), { eventTypes: types, eventSource: events } = ctx;
    reconcileOwners(ctx);
    if (!events?.on || !events.removeListener || (!types?.CHAT_CHANGED && !types?.CHARACTER_RENAMED)) return () => {};
    const listeners: [string, Listener][] = [];
    function listen(event: string | undefined, action: Listener) {
        if (!event) return;
        events.on(event, action);
        listeners.push([event, action]);
    }
    let stopped = false;
    let previous = snapshot(ctx);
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
        cancel();
        previous = snapshot(api());
    }
    listen(types.PERSONA_CHANGED, () => {
        unconfirmedSelection.delete(api().powerUserSettings);
        onSelection();
    });
    listen(types.PERSONA_LOCK_CHANGED, change => {
        // 默认身份或角色关联改变后，若聊天锁仍指向同一候选，就让校验继续。
        if (change && typeof change === 'object' && 'type' in change &&
            (change.type === 'default' || change.type === 'character')) {
            const task = pending.get(events);
            if (!task || selectionId(api()) === task.id) return;
        }
        onSelection();
    });
    listen(types.PERSONA_SELECTION_REQUESTED, onSelection);

    // 1.20.1 在单聊和群聊都装入新元数据后才发 CHAT_CHANGED。原生人设加载器只按聊天名去重。
    listen(types.CHAT_CHANGED, async name => {
        if (stopped) return;
        const before = previous, host = api(), now = snapshot(host);
        previous = now?.name === name ? now : undefined;
        const running = pending.get(events);
        // 原版重载同一聊天时会换掉元数据对象。只在正式重载事件后接续同一候选的校验。
        if (running && previous && running.chat.target === previous.target && selectionId(host) === running.id) {
            running.chat = previous;
            return;
        }
        cancel();
        if (!before || !now || !name || now.name !== name || before.name !== name ||
            before.target === now.target || before.metadata === now.metadata) return;
        const id = selectionId(host);
        if (!id || typeof id !== 'string' || id !== id.trim()) return;
        const task = { chat: now, id, control: new AbortController() };
        pending.set(events, task);
        const stillCurrent = () => {
            if (task.control.signal.aborted || stopped) return false;
            const live = api();
            return live.chatMetadata === task.chat.metadata && chatTarget(live) === task.chat.target &&
                selectionId(live) === id && Object.hasOwn(live.powerUserSettings.personas, id);
        };
        try {
            const { getItem, canActivate, current, activate } = await import('./host.js');
            if (!stillCurrent()) return;
            const item = getItem(id);
            if (!item || !canActivate(item)) return;
            const active = await current();
            if (!active || active === id || !stillCurrent()) return;
            // persona-get 只查设置。和原生加载器一样核对实际头像列表，缺图时不创建也不解锁。
            const response = await fetch('/api/avatars/get', {
                method: 'POST', headers: host.getRequestHeaders(), mode: 'same-origin', redirect: 'error',
                signal: AbortSignal.any([task.control.signal, AbortSignal.timeout(5000)]),
            });
            if (!response.ok || !stillCurrent()) return;
            const avatars: unknown = await response.json();
            if (!Array.isArray(avatars) || !avatars.includes(id) || !stillCurrent()) return;
            if (await current() === active && stillCurrent()) await activate(id, stillCurrent);
        } catch { /* 校验中断或原生命令失败时，不再尝试按名字切换。 */ }
        finally { if (pending.get(events) === task) pending.delete(events); }
    });

    return () => {
        stopped = true;
        cancel();
        previous = undefined;
        for (const [event, action] of listeners) events.removeListener(event, action);
        listeners.length = 0;
    };
}
