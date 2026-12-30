import type { api } from './host.js';

type Host = ReturnType<typeof api>;
type Account = Record<string, string>;
type Snapshot = () => Account | undefined | Promise<Account | undefined>;
export type SaveTarget = string | { removed: string };
type Power = Host['powerUserSettings'];

// 删除只有在姓名表和描述表里都没有这条记录时才算完成。同 ID 恢复的新卡不能再删一次。
function matches(target: SaveTarget, power?: Power) {
    if (typeof target === 'string') return true;
    const absent = (rows: unknown) => !!rows && typeof rows === 'object' && !Array.isArray(rows) && !Object.hasOwn(rows, target.removed);
    return absent(power?.personas) && absent(power?.persona_descriptions);
}
const key = 'persona-manager.save';
const timeout = 10000;
const marker = (data?: Account) => data && Object.hasOwn(data, key) ? data[key] : undefined;

// 1.20.2 的设置接口即使写文件异常也可能返回 200。独立读取服务器副本，
// 对照本次随机标记。不要把回执中仍引用页面对象的 power_user 当成落盘证明。
async function readOnce(ctx: Host, signal: AbortSignal) {
    const response = await fetch('/api/settings/get', {
        method: 'POST', headers: ctx.getRequestHeaders(), body: '{}',
        cache: 'no-store', mode: 'same-origin', redirect: 'error', signal,
    });
    if (!response.ok) throw new Error('settingsPending');
    const { settings } = await response.json();
    const data = typeof settings === 'string' ? JSON.parse(settings) : settings;
    const account = data?.accountStorage;
    if (!account || typeof account !== 'object' || Array.isArray(account)) throw new Error('settingsPending');
    return { account: account as Account, power: data?.power_user as Power | undefined };
}

// 请求已读到旧状态、响应仍在途中时也可能收到写入通知。遇到交叠只复查一次，
// 若还在变化，交由用户重试。正常保存仍只读一次。
async function readAccount(ctx: Host, signal: AbortSignal, revision: () => number) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const start = revision();
        const data = await readOnce(ctx, signal);
        if (signal.aborted) break;
        if (revision() === start) return data;
    }
    throw new Error('settingsPending');
}

function sameStorage(a: Account, b: Account) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && b[k] === a[k]);
}

// 只保存本页最近一次提交的短标记，不留账号内容，也不改写宿主的 fetch 或保存函数。
type Watch = { warn: () => void; stop?: () => void; close: () => void; busy: number };
let watch: Watch | undefined;
export function watchSaves(warn: () => void) {
    watch?.close();
    const { eventSource: source, eventTypes: types } = window.SillyTavern.getContext();
    const changed = types?.PERSONA_CHANGED, updated = types?.SETTINGS_UPDATED;
    const signal = new AbortController();
    let recent: string | undefined;
    const settled = () => { recent = undefined; };
    // 原生切换会先安排一次设置提交。只有上次还没回执就又切换，才需要和改稿一样核对顺序。
    const switched = async (id?: string) => {
        if (!id || watch !== active) return;
        const previous = recent;
        recent = id;
        if (!previous || previous === id || active.busy) return;
        try {
            const { confirmSettings } = await import('./host.js');
            if (watch !== active || active.busy || recent !== id) return;
            // 不在原版选人事件中等待下一次保存通知。
            void Promise.resolve(confirmSettings(id, signal.signal, () => {})).then(ok => {
                if (!ok && watch === active && !active.busy) warn();
            }, () => { if (watch === active) warn(); });
        } catch { if (watch === active) warn(); }
    };
    const linked = typeof source?.on === 'function' && typeof source.removeListener === 'function' && changed && updated;
    const active: Watch = { warn, busy: 0, close() {
        if (watch !== active) return;
        watch = undefined;
        signal.abort();
        active.stop?.();
        if (linked) {
            source.removeListener(changed!, switched);
            source.removeListener(updated!, settled);
        }
    } };
    watch = active;
    if (linked) {
        source.on(changed!, switched);
        source.on(updated!, settled);
    }
    return active.close;
}

function protectLatest(ctx: Host, target: SaveTarget, snapshot: Snapshot, token: string, previous: string | null, active: Watch, repaired: boolean) {
    const { eventSource: source, accountStorage: storage } = ctx;
    const updated = ctx.eventTypes.SETTINGS_UPDATED!;
    const controller = new AbortController();
    const live = () => window.SillyTavern.getContext();
    const current = () => {
        if (controller.signal.aborted) return false;
        const host = live();
        return host.accountStorage === storage && storage?.getItem(key) === token && matches(target, host.powerUserSettings);
    };
    let checking = false, revision = 0;
    const inspect = async () => {
        let owner = false;
        try {
            if (!current()) return;
            const old = await snapshot();
            if (!old || marker(old) === token || !current() || checking) return;
            owner = checking = true;
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
            const { account: disk } = await readAccount(live(), signal, () => revision);
            if (!current() || marker(disk) === token) return; // 仅回执乱序，无需再写。
            // 只给本页见到的上一份请求补交一次。来源不明、账号已变或再次乱序时只提示。
            if (repaired || (marker(old) ?? null) !== previous || !sameStorage(disk, old)) {
                active.warn();
                return;
            }
            if (!await confirmWrite(live(), target, controller.signal, () => {}, snapshot, true) && !controller.signal.aborted) active.warn();
        } catch {
            if (!controller.signal.aborted) active.warn();
        } finally { if (owner) checking = false; }
    };
    const late = () => {
        revision++;
        if (!checking) void inspect();
    };
    active.stop?.();
    active.stop = () => {
        controller.abort();
        source.removeListener(updated, late);
    };
    // 事件总线会依次 await 每个监听器，不能在这里等待下一次事件。
    source.on(updated, late);
}

export function confirmWrite(ctx: Host, target: SaveTarget, signal: AbortSignal, waiting: () => void, snapshot: Snapshot, repair = false) {
    const id = typeof target === 'string' ? target : target.removed;
    const source = ctx.eventSource, types = ctx.eventTypes;
    const updated = types?.SETTINGS_UPDATED, edited = types?.PERSONA_UPDATED, renamed = types?.PERSONA_RENAMED;
    if (!updated || !source?.on || !source.removeListener) return true;
    if (signal.aborted || !ctx.accountStorage) return false;
    const storage = ctx.accountStorage, active = watch, switched = types?.PERSONA_CHANGED;
    if (!repair) active?.stop?.();
    const valid = () => {
        const live = window.SillyTavern.getContext();
        return live.accountStorage === storage && matches(target, live.powerUserSettings);
    };
    const previous = storage.getItem(key);
    waiting();
    if (active) active.busy++;
    return new Promise<boolean>(resolve => {
        let token: string, finished = false, checking: AbortController | undefined;
        let initial: Account | undefined, older: Account | undefined, revision = 0;
        const stop = () => finish(false);
        const finish = (ok: boolean) => {
            if (finished) return;
            finished = true;
            if (active) active.busy--;
            clearTimeout(timer);
            checking?.abort();
            source.removeListener(updated, saved);
            if (switched) source.removeListener(switched, mark);
            if (edited) source.removeListener(edited, changed);
            if (renamed) source.removeListener(renamed, changed);
            signal.removeEventListener('abort', stop);
            if (ok && active && active === watch) protectLatest(ctx, target, snapshot, token, previous, active, repair);
            resolve(ok);
        };
        const mark = () => {
            if (finished) return;
            try {
                if (!valid()) return stop();
                checking?.abort();
                checking = undefined;
                token = crypto.getRandomValues(new Uint32Array(3)).join('-');
                storage.setItem(key, token);
            } catch { stop(); }
        };
        const check = async () => {
            try {
                const ack = await snapshot();
                if (finished || !ack) return;
                if (!valid()) return stop();
                if (marker(ack) !== token) {
                    older = (marker(ack) ?? null) === previous ? ack : undefined;
                    return;
                }
                checking?.abort();
                const pending = checking = new AbortController();
                let receipt;
                try { receipt = await readAccount(ctx, pending.signal, () => revision); }
                catch { if (!pending.signal.aborted) stop(); return; }
                if (finished || pending.signal.aborted) return;
                if (!valid() || storage.getItem(key) !== token) return stop();
                const disk = receipt.account;
                if (marker(disk) === token) return finish(matches(target, receipt.power));
                if (older && !repair && sameStorage(disk, older)) {
                    repair = true;
                    mark();
                } else stop();
            } catch { stop(); }
        };
        const saved = () => { revision++; void check(); };
        const changed = (event: unknown) => {
            const editedId = typeof event === 'string' ? event : (event as { avatarId?: unknown } | null)?.avatarId;
            // 原版先改正文再通知。包括改回原内容的情形，每次同卡通知都撤销之前的核验。
            if (!finished && editedId === id) mark();
        };
        let timer = setTimeout(() => {
            try {
                const latest = initial && storage.getState?.();
                // 其他设置连续变更时，宿主可能一直没发出请求。只多等一个窗口，不循环重试。
                if (initial && latest && !sameStorage({ ...initial, [key]: token }, latest) && marker(latest) === token) {
                    timer = setTimeout(stop, timeout);
                    return;
                }
            } catch { /* 读不到状态时保留重试入口。 */ }
            stop();
        }, timeout);
        const listen = source.makeFirst?.bind(source) ?? source.on.bind(source);
        listen(updated, saved);
        if (switched) listen(switched, mark);
        if (edited) listen(edited, changed);
        if (renamed) listen(renamed, changed);
        signal.addEventListener('abort', stop, { once: true });
        mark();
        try { initial = storage.getState?.(); } catch { /* 老版只等待一个窗口。 */ }
    });
}

