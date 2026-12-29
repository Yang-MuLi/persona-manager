import { button } from './dom.js';
import { checkRestore, clearExtras, verifyOwner, watchConnections } from './connections.js';
import { Translations } from './labels.js';

let drawerEntry: HTMLButtonElement | undefined;
let opening: symbol | undefined;
let revision = 0;
let bypass = false;
let hook: HTMLElement | null = null;

let languages: Promise<Translations> | undefined;

function translations() {
    if (languages) return languages;
    const ctx = window.SillyTavern.getContext();
    const ready = Translations.open(ctx.getCurrentLocale() || navigator.language, ctx.extensionSettings?.personaManager?.language);
    languages = ready;
    void ready.catch(() => { if (languages === ready) languages = undefined; });
    return ready;
}

function nativePanel() {
    if (!hook?.isConnected || document.querySelector('#PersonaManagement.openDrawer')) return;
    bypass = true;
    try { (hook.querySelector<HTMLElement>('.drawer-icon') ?? hook).click(); }
    finally { bypass = false; }
}

async function launch() {
    if (opening || document.getElementById('pmx-window')) return;
    const request = Symbol();
    opening = request;
    try {
        const [{ openLibrary }, words] = await Promise.all([import('./library.js'), translations()]);
        if (opening !== request) return;
        if (!drawerEntry?.isConnected) refresh(words);
        await openLibrary(words, () => refresh(words), nativePanel);
    } catch (e) {
        if (opening !== request) return;
        console.error('[Persona Manager]', e instanceof Error ? e.name : 'Load error');
        // 版本不匹配或模块加载失败时，原有设置依然可用。
        document.querySelector<HTMLDialogElement>('#pmx-window')?.close();
        nativePanel();
    } finally { if (opening === request) opening = undefined; }
}

function intercept(event: MouseEvent) {
    if (bypass) return;
    if (event.shiftKey || document.querySelector('#PersonaManagement.openDrawer')) {
        // 后一次操作交给原版。只取消这次打开，保留语言包及抽屉里的管理器入口。
        opening = undefined;
        return;
    }
    const host = window.SillyTavern.getContext();
    if (!host.SlashCommandParser?.commands?.['persona-get'] || !host.powerUserSettings?.personas) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void launch();
}

function refresh(words: Translations) {
    drawerEntry?.remove();
    drawerEntry = undefined;
    const dock = document.querySelector('#persona-management-button h3')?.parentElement;
    if (dock) {
        drawerEntry = button(words.text('brand'), launch, 'mark', 'pmx-entry');
        dock.append(drawerEntry);
    }
}

let stopArtworkSync: (() => void) | undefined;
let stopConnections: (() => void) | undefined;
let cancelStart: (() => void) | undefined;

// 原版面板、斜杠命令也可以复制或删除人设。按需同步附注与立绘，普通新建时清除同 ID 的旧记录。
export function watchArtwork() {
    const { eventTypes, eventSource } = window.SillyTavern.getContext();
    const added = eventTypes?.PERSONA_CREATED, removed = eventTypes?.PERSONA_DELETED;
    if ((!added && !removed) || !eventSource) return;
    const sync = async (data: unknown, created: boolean) => {
        if (!data || typeof data !== 'object') return;
        const { avatarId: to, duplicatedFromAvatarId: source } = data as Record<string, unknown>;
        const from = created && typeof source === 'string' && source ? source : undefined;
        if (typeof to !== 'string' || !to || to === from) return;
        if (created && !from && to.endsWith(' (Persona).png')) {
            try { await (await import('./host.js')).refreshConverted(to); }
            catch { /* 无法核对当前身份时，保留原生状态。 */ }
        }
        const ctx = window.SillyTavern.getContext();
        try { clearExtras(ctx, to); }
        catch { /* 不能保存设置时，仍让酒馆完成原生操作。 */ }
        if (!from) return;
        try { verifyOwner(ctx, from); }
        catch { return; } // 身份无法核对时跳过复制附加资料。
        const prefs = ctx.extensionSettings?.personaManager;
        if (prefs?.cardInfo && Object.hasOwn(prefs.cardInfo, from)) {
            try { (await import('./host.js')).syncCardInfo(to, from); }
            catch { /* 附注同步失败时仍允许酒馆完成操作和立绘同步。 */ }
        }
        if (!prefs?.illustrations || !Object.hasOwn(prefs.illustrations, from)) return;
        try {
            const { artwork, linkArtwork } = await import('./art.js');
            linkArtwork(to, artwork(from));
        } catch { /* 不打断酒馆原生的创建、删除操作。 */ }
    };
    const onCreate = (data: unknown) => sync(data, true);
    const onDelete = (data: unknown) => sync(data, false);
    const restore = typeof document !== 'undefined' && document.querySelector<HTMLInputElement>('#personas_restore_input');
    const inspect = () => {
        const file = restore && restore.files?.[0];
        // 只观察原版选择的文件。格式错误由原版提示，不接管或重发它的恢复请求。
        if (file) void checkRestore(window.SillyTavern.getContext(), file).catch(() => {});
    };
    if (restore) restore.addEventListener('change', inspect, { capture: true });
    if (added) eventSource.on(added, onCreate);
    if (removed) eventSource.on(removed, onDelete);
    return () => {
        if (restore) restore.removeEventListener('change', inspect, { capture: true });
        if (added) eventSource.removeListener(added, onCreate);
        if (removed) eventSource.removeListener(removed, onDelete);
    };
}

function attachControls() {
    stopConnections = watchConnections();
    hook?.removeEventListener('click', intercept, true);
    hook = document.querySelector<HTMLElement>('#persona-management-button > .drawer-toggle');
    hook?.addEventListener('click', intercept, true);
    const version = revision;
    void translations().then(words => {
        if (version === revision) refresh(words);
    }).catch(() => { /* 启动时断网，可从原入口再次尝试。 */ });
}

export function mount() {
    cancelStart?.();
    stopConnections?.();
    stopConnections = undefined;
    stopArtworkSync?.();
    stopArtworkSync = watchArtwork();
    // 酒馆在扩展加载后才初始化人设，等就绪再接管笑脸。
    // 已经启动的酒馆会在注册时同步补发 APP_READY，先放好清理函数再订阅。
    const { eventTypes, eventSource } = window.SillyTavern.getContext();
    const ready = eventTypes?.APP_READY;
    if (!ready || !eventSource?.on || !eventSource.removeListener) return attachControls();
    const start = () => {
        if (cancelStart !== cancel) return;
        cancel();
        attachControls();
    };
    const cancel = () => {
        cancelStart = undefined;
        eventSource.removeListener(ready, start);
    };
    cancelStart = cancel;
    eventSource.on(ready, start);
}

export function unmount() {
    ++revision;
    stopConnections?.();
    stopConnections = undefined;
    cancelStart?.();
    stopArtworkSync?.();
    stopArtworkSync = undefined;
    languages = undefined;
    opening = undefined;
    hook?.removeEventListener('click', intercept, true);
    hook = null;
    document.querySelector<HTMLDialogElement>('#pmx-window')?.close();
    drawerEntry?.remove();
    drawerEntry = undefined;
}
