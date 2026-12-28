import { button } from './dom.js';
import { watchConnections } from './connections.js';
import { Translations } from './labels.js';

let drawerEntry: HTMLButtonElement | undefined;
let opening = false;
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
    opening = true;
    const version = revision;
    try {
        const [{ openLibrary }, words] = await Promise.all([import('./library.js'), translations()]);
        if (version !== revision) return;
        if (!drawerEntry?.isConnected) refresh(words);
        await openLibrary(words, () => refresh(words), nativePanel);
    } catch (e) {
        if (version !== revision) return;
        console.error('[Persona Manager]', e instanceof Error ? e.name : 'Load error');
        // 版本不匹配或模块加载失败时，原有设置依然可用。
        document.querySelector<HTMLDialogElement>('#pmx-window')?.close();
        nativePanel();
    } finally { if (version === revision) opening = false; }
}

function intercept(event: MouseEvent) {
    if (bypass || event.shiftKey || document.querySelector('#PersonaManagement.openDrawer')) return;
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
        const prefs = window.SillyTavern.getContext().extensionSettings?.personaManager;
        const touches = (map?: object) => map && (Object.hasOwn(map, to) || (from && Object.hasOwn(map, from)));
        // 原版删除和复用文件名时，收藏不能跟到另一个人设上。没有旧收藏就不写设置。
        if (Array.isArray(prefs?.favorites) && prefs.favorites.includes(to)) {
            try { (await import('./host.js')).forgetFavorite(to); }
            catch { /* 继续清理独立的附注和立绘。 */ }
        }
        if (touches(prefs?.cardInfo)) {
            try { (await import('./host.js')).syncCardInfo(to, from); }
            catch { /* 附注同步失败时仍允许酒馆完成操作和立绘同步。 */ }
        }
        if (!touches(prefs?.illustrations)) return;
        try {
            const { artwork, linkArtwork } = await import('./art.js');
            linkArtwork(to, from ? artwork(from) : undefined);
        } catch { /* 不打断酒馆原生的创建、删除操作。 */ }
    };
    const onCreate = (data: unknown) => sync(data, true);
    const onDelete = (data: unknown) => sync(data, false);
    if (added) eventSource.on(added, onCreate);
    if (removed) eventSource.on(removed, onDelete);
    return () => {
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
    opening = false;
    hook?.removeEventListener('click', intercept, true);
    hook = null;
    document.querySelector<HTMLDialogElement>('#pmx-window')?.close();
    drawerEntry?.remove();
    drawerEntry = undefined;
}
