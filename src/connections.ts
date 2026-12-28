// 监听改名和切换只用酒馆上下文。真正需要核对身份时才加载读写人设的模块。
const api = () => window.SillyTavern.getContext();

type Context = ReturnType<typeof api>;
type Settings = Context['powerUserSettings'];
type Connection = { type: 'character' | 'group'; id: string };
type Listener = (first?: unknown, second?: string) => void;

// 删除中断时，原版查询可能回退到第一条记录。等实际切换事件后再信任当前身份。
export const unconfirmedSelection = new WeakSet<Settings>();

// “角色转人设”按姓名复用同一个文件名。停用期间收不到删除事件，靠描述记录中的随机标记辨认新旧身份。
// 不记录人设正文，不触发整份设置的保存。旧版资料仅从第一次能够辨认身份之后开始保护。
export function reconcileOwners(ctx: Context, changed?: string[]) {
    if (changed && !changed.some(id => typeof id === 'string' && id.endsWith(' (Persona).png'))) return;
    const prefs = ctx.extensionSettings?.personaManager;
    const host = ctx.powerUserSettings;
    if (!prefs || !host?.personas || !host.persona_descriptions) return;
    const favorites = Array.isArray(prefs.favorites) ? prefs.favorites : [];
    let known = prefs.owners && typeof prefs.owners === 'object' && !Array.isArray(prefs.owners) ? prefs.owners : undefined;
    const ids = changed ?? new Set([...Object.keys(known ?? {}), ...Object.keys(prefs.cardInfo ?? {}),
        ...Object.keys(prefs.illustrations ?? {}), ...favorites]);
    const starred = new Set(favorites);
    const before = starred.size;
    for (const id of ids) {
        if (typeof id !== 'string' || !id.endsWith(' (Persona).png')) continue;
        const details = host.persona_descriptions[id];
        const token = known && Object.hasOwn(known, id) && typeof known[id] === 'string' ? known[id] : undefined;
        const attached = starred.has(id) || Object.hasOwn(prefs.cardInfo ?? {}, id) || Object.hasOwn(prefs.illustrations ?? {}, id);
        if (!attached) { if (known) delete known[id]; continue; }
        if (token && (!Object.hasOwn(host.personas, id) || token !== details?.pmxIdentity)) {
            // 只解除旧元数据的关联，服务器上的原图不随之删除。
            if (prefs.cardInfo) delete prefs.cardInfo[id];
            if (prefs.illustrations) delete prefs.illustrations[id];
            starred.delete(id);
            if (known) delete known[id];
        } else if (!token && Object.hasOwn(host.personas, id) && details && typeof details === 'object' &&
            !Array.isArray(details) && Object.isExtensible(details)) {
            const mark = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
            details.pmxIdentity = mark;
            if (!known) prefs.owners = known = {};
            known[id] = mark;
        }
    }
    // 一次恢复可能淘汰很多旧 ID。处理完再写回，避免每删一项就复制整张收藏表。
    if (starred.size !== before) prefs.favorites = [...starred];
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
