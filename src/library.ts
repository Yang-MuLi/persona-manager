import { activate, api, avatarExists, bindNewBook, bookTicket, checkBinding, collidesWithName, confirmBook, confirmSettings, current, duplicate, favoriteIds, fetchImage, forgetFavorite,
    getItem, hasItem, list, loadPortrait, matchesCreation, noteAvatarOverwrite, submittedEdits, portrait, replaced, type BookTicket, type CopyReceipt, type SaveReceipt,
    preferences, readBook, remove, sameProfile, stillBound, storePerson, toggleLock, validatePerson, viewPrefs, type Item, type Lock } from './host.js';
import { button, downloadFile, make } from './dom.js';
import type { SaveTarget } from './saves.js';
import { guardRestore, isRestoreConflict, onChatReady, reviewRestore, stillSameChat } from './connections.js';
import { artUrl, artwork, avatarMatches, confirmAvatar, exportArt, inheritArtwork, linkArtwork, prepareSource, readArtwork, sameArt, storeWithArtwork, type DraftArt } from './art.js';
import { boundedRead, work } from './jobs.js';
import type { Label, Translations } from './labels.js';
import { normalizeBook, orientBook, type Book } from './lore.js';
import { emptyProfile, fileLabel, mayRenameCharacter, selectText, turn, type Extract, type Profile } from './profile.js';
import { drawEditor, drawList, drawToolbar } from './views.js';

type UploadedAvatar = { image: Blob; card: boolean };
type PendingSettings = {
    kind: 'settings' | 'copyWithoutAvatar';
    fields?: ReadonlySet<string>;
    book?: BookTicket;
    avatar?: UploadedAvatar;
};

export type Draft = {
    id: string | null;
    base: Item;
    user: Profile;
    world: string;
    photo: Blob | null;
    art?: DraftArt;
    preview: string;
    source?: Extract;
    book?: Book;
    // 已写入的书独立于下一个 JSON 的预览。取消新导入不能丢掉原书的核对信息。
    pendingWorld?: BookTicket;
    ticket?: BookTicket;
    retryDefault?: boolean;
    settingsPending?: PendingSettings;
    creationConflict?: boolean;
    avatarUnconfirmed?: boolean;
    firstAfterEmpty?: boolean;
    embed: boolean;
    swap: boolean;
    swapLocked?: boolean;
    withPersonality: boolean;
    extractedBody?: string;
    fromAvatar?: string;
    notesOpen?: boolean;
};

const uncertainImports = new Set<string>();

function getPageSize(pageSize?: number) {
    const n = pageSize ?? preferences().perPage ?? Number(api().accountStorage?.getItem('Personas_PerPage'));
    return [5,10,25,50,100,250,500,1000].includes(n) ? n : 25;
}

// 选择标签时不能改变卡册里的已存资料或导入时的原文。
function copyProfile(profile: Profile): Profile {
    return { ...profile, ...(profile.tags ? { tags: [...profile.tags] } : {}) };
}

export function shareProfile(user: Profile, notes: boolean, tags: boolean): Profile {
    const shared = copyProfile(user);
    if (!notes) delete shared.notes;
    if (!tags) delete shared.tags;
    return shared;
}

export function draft(item?: Item): Draft {
    const base = item ?? { id: '', user: emptyProfile(), world: '' };
    return {
        id: item?.id ?? null, base, user: copyProfile(base.user),
        world: base.world, photo: null, preview: '',
        swap: true, withPersonality: true, embed: false,
    };
}

export function draftChanged(f: Draft) {
    if (f.photo || f.art || f.source || f.book || f.pendingWorld || f.settingsPending || f.retryDefault || f.creationConflict || f.world !== f.base.world) return true;
    return !sameProfile(f.user, f.base.user);
}

// 连按 Esc 时浏览器可能发出不可取消的 cancel。接管有草稿的两层对话框，
// 保留子对话框、语言菜单、输入法自己的 Esc，避免一次按键连关两层。
function escapeKey(e: KeyboardEvent, dismiss: () => void) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!e.repeat) dismiss();
}

function guardedDialog(dialog: HTMLDialogElement, dismiss: () => void) {
    dialog.setAttribute('closedby', 'none');
    dialog.oncancel = e => { e.preventDefault(); dismiss(); };
    dialog.onkeydown = e => {
        e.stopPropagation();
        if (e.key === 'Escape' && e.target instanceof Element && e.target.closest('dialog') === dialog) {
            escapeKey(e, dismiss);
        }
    };
}

function focusPane(s: Library, pane?: HTMLElement) {
    // 窄屏切换时按钮会被 CSS 隐藏，浏览器可能下一帧才把焦点退到 body。
    // 直接聚焦可见区域，避免弹出软键盘、滚动或改变草稿选区。
    if (!pane || !s.modal.open || s.loading || !matchMedia('(max-width: 720px)').matches ||
        pane.contains(document.activeElement) || s.modal.querySelector('dialog[open]')) return;
    pane.tabIndex = -1;
    pane.focus({ preventScroll: true });
}

// 仅在本页内存里保留未确认的记录和核对凭据。ID 和描述对象都要匹配，不能交给同名卡或替换后的记录。
const pendingSaves = new WeakMap<object, { id: string; pending: PendingSettings }>();
function owner(id: string) {
    const rows = api().powerUserSettings.persona_descriptions;
    const row = Object.hasOwn(rows, id) ? rows[id] : undefined;
    return row && typeof row === 'object' ? row : undefined;
}

// 每次提交单独保护。上一个窗口的请求晚到时，不能解除新窗口的离页提醒。
function protectSave(signal: AbortSignal, active?: () => boolean) {
    const prevent = (event: BeforeUnloadEvent) => { if (!active || active()) event.preventDefault(); };
    const release = () => {
        window.removeEventListener('beforeunload', prevent);
        signal.removeEventListener('abort', release);
    };
    window.addEventListener('beforeunload', prevent);
    signal.addEventListener('abort', release, { once: true });
    return release;
}

function waitForSave(s: Library, target: SaveTarget) {
    return confirmSettings(target, s.abort.signal, () => s.note(s.tr('savingSettings'), false, 0));
}

// 头像已经传过了。只临时生成核对用的地址，不放回可上传的 photo 字段，避免重试覆盖新图。
async function matchesUpload(id: string, avatar: UploadedAvatar) {
    let url: string | undefined;
    try {
        url = URL.createObjectURL(avatar.image);
        return await avatarMatches(id, url, { uploaded: avatar.card ? avatar.image : undefined });
    } catch { return false; }
    finally { if (url) URL.revokeObjectURL(url); }
}

// 同一张卡改文字或换头像都会收到更新。只在核完图后又收到通知时重新核图。
function watchUpload(id: string, signal: AbortSignal) {
    const { eventSource, eventTypes } = api();
    const event = eventTypes?.PERSONA_UPDATED;
    if (!event || !eventSource?.on || !eventSource.removeListener || signal.aborted) return;
    let revision = 0, stopped = false;
    const changed = (data: unknown) => {
        const target = typeof data === 'string' ? data : (data as { avatarId?: unknown } | null)?.avatarId;
        if (target === id || typeof target !== 'string') revision++;
    };
    const stop = () => {
        if (stopped) return;
        stopped = true;
        eventSource.removeListener(event, changed);
        signal.removeEventListener('abort', stop);
    };
    eventSource.on(event, changed);
    signal.addEventListener('abort', stop, { once: true });
    return { stop, get revision() { return revision; } };
}

// 头像或设置未确认时，原生 ID 已经存在。重试只补缺的那一步，不再新建或复制。
type Retry = PendingSettings | Blob;
function loadItem(s: Library, item?: Item, retry?: Retry) {
    s.releasePending?.();
    delete s.releasePending;
    s.form = draft(item);
    const record = item && owner(item.id);
    const submitted = retry instanceof Blob ? undefined : retry;
    if (item && record && submitted) pendingSaves.set(record, { id: item.id, pending: submitted });
    const saved = record && pendingSaves.get(record);
    const pending = submitted ?? (saved && saved.id === item?.id ? saved.pending : undefined);
    s.dirty = !!(pending || retry);
    if (pending) {
        s.form.settingsPending = pending;
        if (pending.book) s.form.pendingWorld = pending.book;
        s.releasePending = protectSave(s.abort.signal, () => s.modal.open && !!s.form.settingsPending);
        s.note(s.tr('settingsPending'), true, 0);
    }
    if (retry instanceof Blob) {
        s.form.photo = retry;
        s.form.preview = URL.createObjectURL(retry);
        s.note(s.tr('avatarPending'), true);
    }
}

function showSaved(s: Library, currentId: string, id: string | undefined, keepFilters: boolean, retry?: Retry) {
    s.active = currentId;
    s.items = list();
    if (!keepFilters) {
        s.filter = '';
        s.starred = false;
        s.tagFilter = [];
        s.page = 0;
    }
    const selected = s.items.find(item => item.id === (id ?? currentId));
    // 删除后可查看首张，但不能把它标为正在使用。写入目标消失时也不能把重试交给另一张。
    loadItem(s, selected ?? (id ? undefined : s.items[0]), retry);
    if (!id && !currentId && s.items.length) s.note(s.tr('deletedPending'), true);
    s.draw(keepFilters, id ?? s.form.id ?? undefined);
}

export async function openLibrary(words: Translations, refreshButtons: () => void, nativePanel: () => void) {
    if (document.getElementById('pmx-window')) return;
    const session = new Library(words, refreshButtons, nativePanel);
    try { await session.open(); }
    catch (e) {
        session.abort.abort();
        session.modal.remove();
        throw e;
    }
}

export class Library {
    readonly modal = make('dialog');
    readonly panel = make('section', 'pmx-layout');
    readonly alert = make('div', 'pmx-message');
    readonly abort = new AbortController();
    readonly favorite = new Set(favoriteIds());
    readonly tr = (key: Label) => this.words.text(key);
    get language() { return this.words.current; }
    private readonly view = viewPrefs();
    grid = this.view.grid ?? preferences().grid ?? (api().accountStorage?.getItem('Personas_GridView') !== 'false');
    filter = '';
    starred = false;
    // 空数组表示不限标签，null 专门筛出没有标签的人设。
    tagFilter: string[] | null = [];
    page = 0;
    pageSize = getPageSize(this.view.perPage);
    order: 'asc' | 'desc' = this.view.order ?? (api().powerUserSettings.persona_sort_order === 'desc' ? 'desc' : 'asc');
    loading = false;
    dirty = false;
    active = '';
    items: Item[] = [];
    form = draft();
    mobileDetail = false;
    private timer = 0;
    releasePending?: () => void;
    private overwrittenAvatar = '';
    private failedImport?: 'card' | 'book';
    private reading: AbortController | undefined;
    private gallery?: ReturnType<typeof drawList>;
    private editor?: ReturnType<typeof drawEditor>;
    refreshActions?: () => void;

    constructor(readonly words: Translations, readonly refreshButtons: () => void, readonly nativePanel: () => void) {}

    async open() {
        this.modal.id = 'pmx-window';
        this.modal.setAttribute('aria-label', this.tr('brand'));
        this.alert.setAttribute('role', 'status');
        this.alert.hidden = true;
        this.modal.append(this.panel, this.alert);
        // 弹层内的编辑快捷键不能冒泡到聊天的重试、发送或停止按钮。
        this.modal.onkeyup = e => e.stopPropagation();
        guardedDialog(this.modal, () => this.close());
        const dispose = () => {
            if (this.modal.open || this.abort.signal.aborted) return;
            this.abort.abort();
            this.gallery?.dispose();
            clearTimeout(this.timer);
            this.releasePhoto();
            this.modal.remove();
        };
        // 后台页的 close 事件可能晚一帧以上。等 open 属性更新便归还拖放和入口，旧浏览器仍用 close。
        this.modal.onbeforetoggle = e => {
            if (e.newState === 'closed') queueMicrotask(dispose);
        };
        this.modal.onclose = dispose;
        this.modal.onclick = e => {
            if (e.target === this.modal) {
                const { x, y, right, bottom } = this.modal.getBoundingClientRect();
                if (e.clientX < x || e.clientX > right || e.clientY < y || e.clientY > bottom) this.close();
            }
        };
        document.body.append(this.modal);
        this.modal.showModal();
        this.panel.append(make('p', 'pmx-pad', this.tr('busy')));
        const signal = this.abort.signal;
        // 原版换头像没有 PERSONA_UPDATED。只在带着未结束的原版上传打开卡册时，等它重置表单。
        // 取消裁剪可能也会留下文件选择，不能凭有文件就永久禁止导出。
        const overwrite = document.querySelector<HTMLInputElement>('#avatar_upload_overwrite')?.value;
        if (overwrite && document.querySelector<HTMLInputElement>('#avatar_upload_file')?.files?.length) {
            document.getElementById('form_upload_avatar')?.addEventListener('reset', () => {
                this.overwrittenAvatar = overwrite;
            }, { once: true, signal });
        }
        // 控件被禁用或移除时，键盘事件有时落在 body。仅在本窗口独占弹层时兜底。
        window.addEventListener('keydown', e => {
            if ((e.key !== 'Escape' && e.key !== 'Enter') || e.target !== document.body || !this.modal.open ||
                document.querySelector('dialog[open]:not(#pmx-window)')) return;
            e.stopPropagation();
            if (e.key === 'Escape') escapeKey(e, () => this.close());
        }, { capture: true, signal });
        let ready = false;
        let pending: File | undefined;
        const drop = (file: File) => {
            if (!ready) { pending = file; return; }
            if (/\.json$/i.test(file.name)) this.openBook(file);
            else this.openCard(file);
        };
        for (const name of ['dragenter', 'dragover', 'dragleave', 'drop'] as const) {
            window.addEventListener(name, e => {
                if (!this.modal.open || !e.dataTransfer?.types.includes('Files')) return;
                e.preventDefault();
                e.stopImmediatePropagation();
                if (this.loading || this.modal.querySelector('dialog[open]')) return;
                this.modal.classList.toggle('pmx-drag', name === 'dragenter' || name === 'dragover');
                if (name === 'drop' && e.dataTransfer.files.length === 1) {
                    drop(e.dataTransfer.files[0]!);
                }
            }, { capture: true, signal });
        }
        this.items = list();
        // 切聊天时，头像列表可能比卡册晚到。按宿主此刻的身份更新，避免乱序事件或首次查询盖回旧标记。
        const { eventSource, eventTypes, chatMetadata, powerUserSettings } = api();
        let revision = 0;
        const refresh = async () => {
            if (!this.modal.open || signal.aborted) return;
            const request = ++revision;
            const valid = () => request === revision && !signal.aborted && this.modal.open;
            let id: string;
            try { id = await current(); }
            catch { if (valid()) this.note(this.tr('hostVersion'), true); return; }
            if (!valid() || this.active === id) return;
            const previous = this.active;
            this.active = id;
            if (!ready) return;
            this.gallery?.updateActive(previous);
            if (this.form.id === previous || this.form.id === id) {
                this.editor?.updateActive();
                this.refreshActions?.();
            }
        };
        const listen = (event: string | undefined, callback: (data?: unknown) => void) => {
            if (!event || !eventSource?.on || !eventSource.removeListener) return;
            eventSource.on(event, callback);
            signal.addEventListener('abort', () => eventSource.removeListener(event, callback), { once: true });
        };
        listen(eventTypes?.PERSONA_CHANGED, refresh);
        listen(eventTypes?.PERSONA_DELETED, refresh);
        // 原版在上传头像后才发创建通知。若提前看过这张副本，附注和立绘刚刚补齐。
        // 只更新仍在查看的同一条记录，输入中、保存中或有子窗口时不替换控件。
        listen(eventTypes?.PERSONA_CREATED, data => {
            const copy = data as { avatarId?: string; duplicatedFromAvatarId?: string } | undefined;
            if (!copy?.duplicatedFromAvatarId || copy.avatarId !== this.form.id || !ready || signal.aborted ||
                !this.modal.open || this.dirty || this.loading || this.modal.querySelector('dialog[open]') ||
                document.activeElement?.matches('input,textarea') || replaced(this.form.base)) return;
            const items = list(), found = items.find(row => row.id === copy.avatarId);
            if (!found) return;
            const expanded = this.form.notesOpen;
            this.items = items;
            loadItem(this, found);
            if (expanded) this.form.notesOpen = true;
            this.redrawDetails();
        });
        // 沿用当前人设时，自动上锁只发锁事件。通知只含锁类型，重新核对当前页和已打开的菜单。
        let metadata = chatMetadata, chatLock = metadata?.persona, fallback = powerUserSettings.default_persona;
        const refreshLocks = (ctx = api()) => {
            metadata = ctx.chatMetadata;
            chatLock = metadata?.persona;
            fallback = ctx.powerUserSettings.default_persona;
            if (!ready || signal.aborted || !this.modal.open) return;
            this.gallery?.updateLocks();
            this.refreshActions?.();
        };
        listen(eventTypes?.PERSONA_LOCK_CHANGED, () => refreshLocks());
        // 缺图时原版可能直接清掉聊天锁或默认人设，不发锁事件。正常通知已更新过就跳过。
        onChatReady(eventSource, signal, ctx => {
            if (metadata !== ctx.chatMetadata || chatLock !== ctx.chatMetadata?.persona ||
                fallback !== ctx.powerUserSettings.default_persona) refreshLocks(ctx);
        });
        await refresh();
        if (signal.aborted || !this.modal.open) return;
        loadItem(this, this.items.find(i => i.id === this.active) ?? this.items[0]);
        this.draw();
        if (collidesWithName(api().chatMetadata?.persona, this.active)) this.note(this.tr('avatarCollision'), true);
        ready = true;
        if (pending) { drop(pending); pending = undefined; }
        if (matchMedia('(min-width: 721px)').matches) this.panel.querySelector<HTMLInputElement>('input[type=search]')?.focus();
    }

    note(message: string, error = false, duration = error ? 6500 : 2300) {
        delete this.failedImport;
        clearTimeout(this.timer);
        this.alert.textContent = message;
        this.alert.classList.toggle('pmx-bad', error);
        this.alert.hidden = false;
        if (duration) this.timer = window.setTimeout(() => { this.alert.hidden = true; }, duration);
    }

    private clearNotice() {
        clearTimeout(this.timer);
        delete this.failedImport;
        this.alert.hidden = true;
        this.alert.textContent = '';
        this.alert.classList.remove('pmx-bad');
    }

    private leaveDraft() {
        this.clearNotice();
        this.releasePending?.();
        delete this.releasePending;
        this.releasePhoto();
    }

    private async read<T>(load: (signal: AbortSignal) => Promise<T>) {
        const control = new AbortController();
        this.reading = control;
        const cancel = () => control.abort();
        this.abort.signal.addEventListener('abort', cancel, { once: true });
        let action: HTMLButtonElement | undefined;
        const show = window.setTimeout(() => {
            action = button(this.tr('cancelRead'), cancel, 'close', 'pmx-stop');
            this.modal.append(action);
        }, 320);
        try { return await boundedRead(control, load); }
        finally {
            clearTimeout(show);
            action?.remove();
            if (this.reading === control) this.reading = undefined;
            this.abort.signal.removeEventListener('abort', cancel);
        }
    }

    async task<T>(action: () => Promise<T>, mode?: 'card' | 'book' | 'save'): Promise<T | undefined> {
        if (this.loading || this.abort.signal.aborted) return;
        this.loading = true;
        // inert 会让焦点退到页面上，读取期间 Esc 也需要能到达主对话框。
        if (this.panel.contains(document.activeElement)) this.modal.focus({ preventScroll: true });
        this.panel.inert = true;
        this.modal.classList.add('pmx-busy');
        const importing = mode === 'save' ? undefined : mode;
        const release = mode === 'save' ? protectSave(this.abort.signal) : undefined;
        try {
            const result = await action();
            if (importing && this.failedImport === importing) this.clearNotice();
            return result;
        }
        catch (reason) {
            if (!this.abort.signal.aborted && !(reason instanceof Error && reason.message === 'cancel')) {
                this.note(this.words.readable(reason), true);
                if (importing) this.failedImport = importing;
            }
        } finally {
            release?.();
            this.loading = false;
            this.panel.inert = false;
            this.modal.classList.remove('pmx-busy');
            this.restoreFocus();
        }
    }

    private restoreFocus() {
        if (this.modal.open && document.activeElement === document.body && !this.modal.querySelector('dialog[open]')) {
            this.modal.focus({ preventScroll: true });
        }
    }

    draw(keepPlace = false, reveal?: string) {
        const place = keepPlace ? this.gallery?.place() : undefined;
        this.modal.lang = this.language;
        this.modal.dataset.drop = this.tr('drop');
        this.modal.setAttribute('aria-label', this.tr('brand'));
        this.modal.classList.toggle('pmx-detail', this.mobileDetail);
        this.gallery?.dispose();
        this.gallery = drawList(this, place, reveal);
        this.editor = drawEditor(this);
        this.panel.replaceChildren(drawToolbar(this), this.gallery.root, this.editor.root);
        this.restoreFocus();
    }

    returnToGallery() {
        this.mobileDetail = false;
        this.modal.classList.remove('pmx-detail');
        // 手机详情页里的卡册没有布局盒。返回后才能恢复视口。
        this.gallery?.restoreScroll();
        focusPane(this, this.gallery?.root);
    }

    resumeDraft() {
        // 没保存的新卡还没有 ID。直接显示原编辑区，保留选区、照片与未完成的修改。
        this.mobileDetail = true;
        this.modal.classList.add('pmx-detail');
        focusPane(this, this.editor?.root);
    }

    updateList(keepPlace = false, refocus?: 'favorite' | 'sort') {
        const old = this.gallery;
        if (!old) return;
        const place = keepPlace ? old.place() : undefined;
        old.dispose();
        this.gallery = drawList(this, place);
        old.root.replaceWith(this.gallery.root);
        if (refocus) this.gallery[refocus].focus({ preventScroll: true });
        else this.restoreFocus();
    }

    updateEditor() {
        this.modal.classList.toggle('pmx-detail', this.mobileDetail);
        this.gallery?.select();
        this.editor = drawEditor(this);
        this.panel.querySelector('.pmx-editor')?.replaceWith(this.editor.root);
        this.restoreFocus();
    }

    change() {
        const dirty = draftChanged(this.form);
        if (dirty === this.dirty) return;
        this.dirty = dirty;
        const editor = this.panel.querySelector('.pmx-editor');
        if (!editor) return;
        this.panel.classList.toggle('pmx-dirty', dirty);
        const save = editor.querySelector<HTMLButtonElement>('[data-save]');
        if (save) save.disabled = !!this.form.id && !dirty;
        const out = editor.querySelector<HTMLButtonElement>('[data-export]');
        if (out) {
            out.disabled = dirty;
            out.title = this.tr(dirty ? 'saveFirst' : 'copyCard');
        }
        const use = editor.querySelector<HTMLButtonElement>('[data-use]');
        if (use && this.form.id) {
            const label = this.tr(dirty ? 'saveUse' : 'use');
            use.setAttribute('aria-label', label);
            use.title = label;
            use.querySelector('span')!.textContent = label;
        }
    }

    // 换语言或补齐副本资料时，正文和展开的注释都要保留选区及滚动位置。
    private redrawDetails() {
        const top = this.panel.querySelector('.pmx-scroll')?.scrollTop;
        const advanced = this.panel.querySelector<HTMLDetailsElement>('.pmx-advanced')?.open;
        const positions = Array.from(this.panel.querySelectorAll('textarea'), area => ({
            id: area.id, start: area.selectionStart, end: area.selectionEnd, direction: area.selectionDirection, top: area.scrollTop,
        }));
        this.draw(true);
        if (advanced) this.panel.querySelector('.pmx-advanced')?.setAttribute('open', '');
        for (const pos of positions) {
            if (!pos.id) continue;
            const field = this.panel.querySelector<HTMLTextAreaElement>('#' + pos.id);
            if (field) {
                field.setSelectionRange(pos.start, pos.end, pos.direction);
                field.scrollTop = pos.top;
            }
        }
        if (top) this.panel.querySelector('.pmx-scroll')?.scrollTo(0, top);
    }

    async chooseLanguage(choice: string) {
        if (!this.alert.hidden && (this.alert.textContent === this.tr('langFail') || this.alert.textContent === this.tr('langTemporary'))) {
            this.clearNotice();
        }
        await this.task(async () => {
            const previous = this.language;
            const saved = await this.words.choose(choice, api().getCurrentLocale() || navigator.language, this.abort.signal);
            if (this.abort.signal.aborted) return;
            if (previous !== this.language) {
                this.refreshButtons();
                this.redrawDetails();
            }
            if (!saved) this.note(this.tr('langTemporary'), true);
            else if (this.form.settingsPending) this.note(this.tr('settingsPending'), true, 0);
        });
        this.panel.querySelector<HTMLButtonElement>('.pmx-lang')?.focus({ preventScroll: true });
    }

    popup(title: string, cls = '', changed?: () => boolean) {
        const pop = make('dialog', 'pmx-pop ' + cls);
        pop.setAttribute('aria-label', title);
        const row = make('div', 'pmx-line pmx-pop-head');
        const dismiss = () => {
            if (changed?.()) this.confirm(this.tr('discardExpanded'), this.tr('discardYes'), () => pop.close());
            else pop.close();
        };
        if (changed) guardedDialog(pop, dismiss);
        row.append(make('h3', 'pmx-fill', title), button(this.tr('close'), dismiss, 'close', 'pmx-ghost', true));
        pop.append(row);
        this.modal.append(pop);
        pop.onclose = () => pop.remove();
        return pop;
    }

    leave(action: () => void, ready?: () => boolean) {
        this.guard(() => {
            if (ready && !ready()) return;
            this.modal.close();
            action();
        });
    }

    openBoundBook(id: string, world: string, open: () => void) {
        this.guard(() => void this.task(async () => {
            if (await current() !== id || this.form.id !== id || this.form.world !== world || !stillBound(id, world)) {
                this.active = await current().catch(() => '');
                this.draw(true);
                throw new Error('staleAction');
            }
            if (this.abort.signal.aborted) return;
            this.modal.close();
            open();
        }));
    }

    async openDirectory() {
        if (this.modal.querySelector('dialog[open]')) return;
        const chooser = await this.task(() => import('./directory.js'));
        if (!chooser || this.abort.signal.aborted || this.modal.querySelector('dialog[open]')) return;
        try { chooser.directory(this); }
        catch { this.note(this.tr('failed'), true); }
    }

    lock(id: string, type: Lock, menu: Parameters<typeof toggleLock>[2]) {
        const apply = () => void this.task(async () => {
            try { await toggleLock(id, type, menu); }
            finally {
                this.active = await current().catch(() => '');
                if (!this.abort.signal.aborted) this.draw(true);
            }
        });
        if (type === 'default' || type === 'character') {
            this.confirm(this.tr(type === 'default' ? 'confirmDefault' : 'confirmCharacter'), this.tr('apply'), apply);
        } else apply();
    }

    manage(id: string, action: 'copy' | 'remove') {
        if (this.dirty) { this.note(this.tr('saveFirst'), true); return; }
        if (this.form.id !== id || !this.fresh(this.form.base)) return;
        void this.task(async () => {
            let target: string | undefined, copied: Item | undefined;
            let retry: Retry | undefined;
            let unconfirmed = false;
            if (action === 'copy') {
                const receipt: CopyReceipt = {};
                target = await duplicate(id, receipt);
                copied = receipt.created ?? getItem(target);
                if (!copied || replaced(copied) || replaced(this.form.base)) throw new Error('conflict');
                inheritArtwork(target, id);
                if (this.abort.signal.aborted) return;
                if (receipt.photo) {
                    if (!await matchesUpload(target, { image: receipt.photo, card: true })) retry = receipt.photo;
                }
                if (this.abort.signal.aborted) return;
                const incomplete = !!receipt.lateFailure && !receipt.photo;
                if (!retry && !await waitForSave(this, target)) retry = {
                    kind: incomplete ? 'copyWithoutAvatar' : 'settings',
                    ...(receipt.photo && { avatar: { image: receipt.photo, card: true } }),
                };
                if (this.abort.signal.aborted) return;
                if (!retry) this.note(this.tr(incomplete ? 'copyPending' : 'savedCopy'), incomplete);
            } else {
                if (!await remove(id)) return;
                this.clearNotice();
                this.favorite.delete(id);
                linkArtwork(id);
                // 宿主可能已经发过删除事件。只在旧版本没有通知时补一次清理。
                forgetFavorite(id);
                unconfirmed = !await this.saveRemoval(id);
                if (this.abort.signal.aborted) return;
            }
            const active = await current().catch(() => '');
            if (this.abort.signal.aborted) return;
            if (copied && (replaced(copied) || !hasItem(copied.id))) throw new Error('conflict');
            this.mobileDetail = true;
            showSaved(this, active, target, false, retry);
            if (unconfirmed) this.note(this.tr('deleteUnconfirmed'), true, 0);
        }, 'save');
    }

    // 头像已删，酒馆还在等待整份设置的防抖提交。重试只能提交设置，不再发送删除命令。
    private async saveRemoval(id: string) {
        const { accountStorage, powerUserSettings } = api();
        const { signal } = this.abort;
        const valid = () => {
            const ctx = api();
            if (ctx.accountStorage !== accountStorage || ctx.powerUserSettings !== powerUserSettings) throw new Error('staleAction');
            return !signal.aborted && !hasItem(id) && !owner(id);
        };
        while (valid()) {
            const saved = await waitForSave(this, { removed: id });
            if (!valid()) break;
            this.clearNotice();
            if (saved) return true;
            const pop = this.question(this.tr('deleteUnconfirmed'), this.tr('retrySettings'));
            const retry = await new Promise<boolean>(resolve => {
                const dismiss = () => pop.close();
                signal.addEventListener('abort', dismiss, { once: true });
                pop.addEventListener('close', () => {
                    signal.removeEventListener('abort', dismiss);
                    resolve(pop.returnValue === 'ok');
                }, { once: true });
            });
            if (!retry) break;
        }
        return false;
    }

    confirm(message: string, action: string, then: () => void, extra?: HTMLElement) {
        if (this.loading) return;
        this.question(message, action, then, extra);
    }

    private question(message: string, action: string, then?: () => void, extra?: HTMLElement) {
        const pop = make('dialog', 'pmx-pop');
        pop.setAttribute('aria-label', message);
        const bar = make('div', 'pmx-line pmx-end');
        const no = button(this.tr('cancel'), () => pop.close());
        const yes = button(action, () => { pop.close('ok'); then?.(); }, undefined, 'pmx-primary');
        bar.append(no, yes);
        pop.append(make('h3', '', message));
        if (extra) pop.append(extra);
        pop.append(bar);
        this.modal.append(pop);
        pop.onclose = () => pop.remove();
        pop.showModal();
        no.focus();
        return pop;
    }

    guard(action: () => void) {
        if (this.loading) return;
        // 超时只说明还没有回执，已提交的内容仍在酒馆内存中。不能把离开说成撤销。
        if (this.form.settingsPending) this.confirm(this.tr('leavePending'), this.tr('leaveAnyway'), () => {
            this.clearNotice();
            action();
        });
        else if (this.dirty) this.confirm(this.tr('discard'), this.tr('discardYes'), action);
        else action();
    }

    close() {
        if (this.reading) { this.reading.abort(); return; }
        this.guard(() => this.modal.close());
    }
    releasePhoto() {
        // 保存并使用会紧接着关窗。交还地址时同时清掉引用，关窗清理不再重复释放。
        const f = this.form;
        if (f.preview) URL.revokeObjectURL(f.preview);
        if (f.art?.url && f.art.url !== f.preview) URL.revokeObjectURL(f.art.url);
        f.preview = '';
        if (f.art) f.art.url = '';
    }

    fresh(item?: Item) {
        const now = item && getItem(item.id);
        if (item && now && !replaced(item) && now.invalid === item.invalid &&
            now.world === item.world && sameProfile(now.user, item.user)) return true;
        // 原版覆盖人设时可能复用同一路径。保留正在编辑的草稿，先让用户看到新卡，再接受下一次操作。
        this.refreshSaved();
        this.note(this.tr('stalePersona'), true);
        return false;
    }

    refreshSaved() {
        this.items = list();
        this.favorite.clear();
        for (const id of favoriteIds()) this.favorite.add(id);
        if (!this.dirty) loadItem(this, this.items.find(row => row.id === this.form.id) ?? this.items[0]);
        this.draw(true);
    }

    select(item?: Item) {
        const go = () => {
            if (item && !this.fresh(item)) return;
            const hadArt = !!this.form.art;
            this.leaveDraft();
            loadItem(this, item);
            this.mobileDetail = true;
            if (hadArt) this.draw(true);
            else this.updateEditor();
            focusPane(this, this.editor?.root);
        };
        if (item && this.form.id === item.id) {
            if (this.dirty || this.fresh(this.form.base)) this.resumeDraft();
        }
        else this.guard(go);
    }

    switchTo(target: Item) {
        // 草稿撤回时列表可能已经刷新，两处切换按钮都要核对用户正在看的详情。
        const item = target.id === this.form.id ? this.form.base : target;
        const sameChat = stillSameChat();
        this.guard(() => void this.task(async () => {
            if (!this.fresh(item)) return;
            try {
                const active = await current();
                if (!sameChat()) throw new Error('staleAction');
                if (item.id === active) {
                    if (!this.fresh(item)) return;
                } else await activate(item.id, () => {
                    if (!this.fresh(item)) throw new Error('stalePersona');
                    return sameChat();
                });
            } catch (error) {
                this.active = await current().catch(() => '');
                if (!this.abort.signal.aborted) this.draw(true);
                throw error;
            }
            this.modal.close();
        }));
    }

    pick(accept: string, apply: (file: File) => void) {
        const input = make('input');
        input.type = 'file';
        input.accept = accept;
        // WebView 需要一个仍挂在文档上的输入框，才能把选中的本机文件交回来。
        input.hidden = true;
        input.onchange = () => {
            const chosen = input.files?.[0];
            input.remove();
            if (chosen) apply(chosen);
        };
        input.oncancel = () => input.remove();
        this.modal.append(input);
        input.click();
    }

    openCard(sourceImage: File | ((signal: AbortSignal) => Promise<Blob>), fromAvatar?: string) {
        this.guard(() => void this.task(async () => {
            const result = await this.read(async signal => {
                const file = typeof sourceImage === 'function' ? await sourceImage(signal) : sourceImage;
                return work({ kind: 'open', image: file }, signal);
            });
            const source = result.card!;
            const withPersonality = !source.personalitySkipped &&
                (!source.profile.body.trim() || source.profile.body.length + source.personality.length + 2 <= 256000);
            const body = selectText(source, withPersonality, true);
            const hadArt = !!this.form.art;
            const next: Draft = {
                ...draft(), source, extractedBody: body, withPersonality, user: { ...copyProfile(source.profile), body },
                ...(fromAvatar ? { fromAvatar } : {}),
                photo: result.png, preview: URL.createObjectURL(result.png),
            };
            if (result.artwork) {
                const { image, preview, thumb, width, height, crop } = result.artwork;
                try {
                    next.art = {
                        source: { image, preview, ...(thumb ? { thumb } : {}), width, height, format: 'png' }, crop, url: URL.createObjectURL(preview),
                    };
                } catch (error) {
                    URL.revokeObjectURL(next.preview);
                    throw error;
                }
            }
            this.leaveDraft();
            this.form = next;
            if (source.book) this.form.book = source.book;
            this.dirty = true;
            this.mobileDetail = true;
            if (hadArt || this.form.art) this.draw(true);
            else this.updateEditor();
        }, 'card'));
    }

    pickPhoto(fresh = false) {
        const open = () => this.pick('image/png,image/jpeg,image/webp', file => void this.openPhoto(file, fresh));
        if (fresh) this.guard(open);
        else open();
    }

    // 只有明确选择照片，或对已保存的立绘重新取景，才打开选框。角色卡导入不走这里。
    async openPhoto(file?: File, fresh = false) {
        const form = this.form;
        const existing = file ? undefined : artwork(form.id);
        const data = await this.task(() => this.read(async signal => {
            // 加载失败时不能留下一个独立的图片读取任务，影响下一次导入的取消按钮。
            const picker = await import('./crop.js');
            if (signal.aborted) throw new Error('cancel');
            if (!file && form.art) return { source: form.art.source, picker };
            const image = file ?? existing;
            if (!image) throw new Error('artMissing');
            const source = await prepareSource(image, signal);
            return { source, picker };
        }));
        if (!data || this.abort.signal.aborted || this.form !== form) return;
        const { source, picker } = data;
        const url = URL.createObjectURL(source.preview);
        let preview: string | undefined;
        let adopted = false;
        try {
            const crop = await picker.chooseCrop(this, { url, width: source.width, height: source.height },
                file ? undefined : form.art?.crop ?? existing?.crop);
            if (!crop || this.abort.signal.aborted || this.form !== form) return;
            await this.task(async () => {
                const { png, matches } = await this.read(async signal => {
                    const { png } = await work({ kind: 'crop', image: source.image, crop, nativeFrame: true }, signal);
                    if (signal.aborted) throw new Error('cancel');
                    preview = URL.createObjectURL(png);
                    // 头像可以在原版单独改掉。只有明确应用旧取景时才回读，不在打开卡册时逐张请求。
                    const matches = form.id && !form.avatarUnconfirmed && source.saved && existing?.key === source.saved.key &&
                        crop.x === existing.crop.x && crop.y === existing.crop.y && crop.size === existing.crop.size &&
                        await avatarMatches(form.id, preview, { signal });
                    return { png, matches };
                });
                if (this.abort.signal.aborted || this.form !== form) return;
                if (matches) {
                    if (form.art) {
                        this.releasePhoto();
                        delete form.art;
                        form.photo = null;
                        this.dirty = draftChanged(form);
                        this.draw(true);
                    }
                    return;
                }
                if (fresh) {
                    this.leaveDraft();
                    this.form = draft();
                } else this.releasePhoto();
                this.form.art = { source, crop, url };
                this.form.photo = png;
                this.form.preview = preview!;
                adopted = true;
                this.dirty = true;
                this.mobileDetail = true;
                this.draw(true);
            });
        } catch (e) {
            if (!this.abort.signal.aborted) this.note(this.words.readable(e), true);
        } finally {
            if (!adopted) {
                if (preview) URL.revokeObjectURL(preview);
                URL.revokeObjectURL(url);
            }
        }
    }

    showArtwork(id: string | null) {
        const staged = id === this.form.id ? this.form.art : undefined;
        const saved = artwork(id);
        if (!staged && !saved && !id) return;
        const pop = this.popup(this.tr('viewArt'), 'pmx-art-view');
        const box = make('div', 'pmx-art-stage');
        const image = make('img');
        image.alt = this.tr('viewArt');
        image.decoding = 'async';
        const url = staged ? URL.createObjectURL(staged.source.image) : '';
        const zoom = button(this.tr('actualSize'), () => {
            const on = box.classList.toggle('pmx-art-zoomed');
            zoom.setAttribute('aria-pressed', String(on));
            zoom.querySelector('span')!.textContent = this.tr(on ? 'fitArt' : 'actualSize');
            zoom.title = this.tr(on ? 'fitArt' : 'actualSize');
            zoom.setAttribute('aria-label', zoom.title);
            box.scrollTo(0, 0);
        }, 'expand', 'pmx-ghost');
        zoom.disabled = true;
        const dims = make('span', 'pmx-muted pmx-fill');
        image.onload = () => {
            dims.textContent = image.naturalWidth + ' × ' + image.naturalHeight;
            zoom.disabled = false;
        };
        image.onerror = () => { image.hidden = true; box.append(make('p', 'pmx-muted', this.tr('artMissing'))); };
        image.src = url || (saved ? artUrl(saved) : portrait(id!));
        box.append(image);
        const bar = make('div', 'pmx-line pmx-art-bar');
        bar.append(dims, zoom);
        pop.append(box, bar);
        const clean = () => {
            this.abort.signal.removeEventListener('abort', clean);
            pop.removeEventListener('close', clean);
            if (url) URL.revokeObjectURL(url);
        };
        this.abort.signal.addEventListener('abort', clean, { once: true });
        pop.addEventListener('close', clean, { once: true });
        pop.showModal();
    }

    openBook(file: File) {
        void this.task(async () => {
            if (file.size > 6 * 1024 * 1024) throw new Error('tooMuchText');
            this.form.book = await this.read(async signal => {
                const text = await file.text();
                if (signal.aborted) throw new Error('cancel');
                let parsed: unknown;
                try { parsed = JSON.parse(text); } catch { throw new Error('badBook'); }
                // 大型 JSON 在解析、整理、绘制之间让出事件循环，避免跨线程复制数千个条目。
                const large = file.size >= 1024 * 1024;
                const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));
                if (large) await pause();
                if (signal.aborted) throw new Error('cancel');
                const book = normalizeBook(parsed, file.name.replace(/\.json$/i, ''));
                if (large) await pause();
                return book;
            });
            if (this.form.source) delete this.form.source.book;
            delete this.form.ticket;
            this.form.embed = true;
            this.dirty = true;
            this.mobileDetail = true;
            this.updateEditor();
        }, 'book');
    }

    suggestedName(_names: string[]) {
        return (this.form.ticket ??= bookTicket(this.form.book?.name || this.form.user.name)).name;
    }

    save(use: boolean) {
        void this.task(async () => {
            const f = this.form;
            const info = validatePerson(f.user);
            // 刷新卡册只更新列表。判断改过哪些字段要以打开草稿时的版本为准。
            const base = f.id ? f.base : undefined;
            if (f.id && base?.id !== f.id) throw new Error('missing');
            if (f.id && replaced(f.base)) throw new Error('conflict');
            if (f.id) guardRestore(api(), f.id);
            const first = f.firstAfterEmpty || (!f.id && !Object.keys(api().powerUserSettings.personas).length);
            const sameChat = use || first ? stillSameChat() : undefined;
            const refreshing = Boolean((f.book && f.embed) || f.pendingWorld);
            let id: string;
            let written: string | undefined;
            let pendingBook: BookTicket | undefined;
            const receipt: SaveReceipt = {};
            let edits: ReturnType<typeof submittedEdits>;
            const stillSaved = (forUse = false) => {
                const record = base ?? receipt.created;
                if (!record) return true;
                if (replaced(record) || !hasItem(record.id)) return false;
                if (base && !f.creationConflict && !written) return true;
                const live = getItem(record.id);
                return !!live && (written ? edits.matches(live, forUse) : matchesCreation(live, f.user, f.world));
            };
            const verifySaved = () => { if (!stillSaved()) throw new Error('conflict'); };
            const keepConflict = () => {
                // 同 ID 被替换，或新建时有另一个写入者。保留原输入和原记录，不让重试认领对方的资料。
                if (receipt.created) {
                    f.id = receipt.created.id;
                    f.base = receipt.created;
                    f.creationConflict = true;
                    if (first) f.firstAfterEmpty = true;
                    this.items = list();
                    this.draw(true);
                }
                throw new Error('conflict');
            };
            if (f.creationConflict) verifySaved();
            const previous = f.settingsPending;
            const avatar: UploadedAvatar | undefined = f.photo ? { image: f.photo, card: !f.art } : previous?.avatar;
            let watch: ReturnType<typeof watchUpload>, checked = 0;
            const changed = (id: string) => (watch?.revision ?? 0) !== checked || this.overwrittenAvatar === id;
            const recheck = async (id: string) => {
                checked = watch?.revision ?? 0;
                if (this.overwrittenAvatar === id) this.overwrittenAvatar = '';
                return !!avatar && await matchesUpload(id, avatar) && !changed(id);
            };
            try {
                // 先核对上次已传的图，再决定是否写新书或补交设置。手动另选图片才允许换图。
                if (f.id && !f.photo && avatar) {
                    watch = watchUpload(f.id, this.abort.signal);
                    const matches = await recheck(f.id);
                    if (this.abort.signal.aborted) return;
                    verifySaved();
                    if (!matches) throw new Error('avatarReview');
                }
                if (f.book && f.embed) {
                    const incoming = f.swap && f.source?.book === f.book ? orientBook(f.book, turn) : f.book;
                    const ticket = f.ticket ??= bookTicket(incoming.name);
                    await bindNewBook(incoming, name => {
                        // 写入成功与列表刷新是两步。收到写入确认就记住书名，重试不能再次创建。
                        f.world = name;
                        f.pendingWorld = ticket;
                        delete f.ticket;
                        if (f.book && f.source?.book === f.book) f.swapLocked = true;
                        f.embed = false;
                        delete f.book;
                        if (f.source) delete f.source.book;
                    }, ticket);
                } else if (f.pendingWorld?.name === f.world && f.pendingWorld !== previous?.book) {
                    await confirmBook(f.pendingWorld);
                }
                // 刚导入第二本书后若又选回上次待确认的书，仍需核对第一本的内容。
                pendingBook = f.pendingWorld?.name === f.world ? f.pendingWorld :
                    previous?.book?.name === f.world ? previous.book : undefined;
                // 新建、复制的第一次提交包含全部原生字段。
                const partial = !f.creationConflict && (!f.settingsPending || f.settingsPending.fields);
                edits = submittedEdits(partial ? base : undefined, f.user, f.world, info, f.settingsPending?.fields);
                id = await storeWithArtwork(f.art, async () => {
                    const missing = f.retryDefault && f.id && !f.photo && !await avatarExists(f.id);
                    const photo = missing ? await fetchImage('/img/user-default.png', AbortSignal.timeout(10000), 'photoFail') : f.photo;
                    // 已绑定的新书由 storePerson 在提交前直接回读，比对原件。不再刷新目录或重复发写书通知。
                    if (!pendingBook && f.world && (f.world !== f.base.world || previous?.fields?.has('lorebook'))) await checkBinding(f.world);
                    written = await storePerson(f.id, f.user, f.world, photo, base, receipt, pendingBook);
                    if (missing && !await avatarExists(written)) throw new Error('defaultPending');
                    if (f.photo) {
                        const verify = () => confirmAvatar(written!, f.preview, f.art ? undefined : f.photo!);
                        try { await verify(); }
                        catch (error) {
                            if (base || this.abort.signal.aborted) throw error;
                            verifySaved();
                            // 新建的缩略图刷新断线时，酒馆会把上传成功的图换成默认图。只在确认它是默认图时补传一次。
                            try { await confirmAvatar(written, '/img/user-default.png'); }
                            catch { throw error; }
                            verifySaved();
                            const live = getItem(written);
                            if (!live || this.abort.signal.aborted || !sameProfile(live.user, { ...f.user, name: f.user.name.trim() })
                                || live.world !== f.world) throw error;
                            await storePerson(written, live.user, live.world, f.photo, live, receipt);
                            await verify();
                        }
                        watch = watchUpload(written, this.abort.signal);
                        if (base) noteAvatarOverwrite(written);
                    }
                    return written;
                }, verifySaved);
                verifySaved();
                // 读书或更新字段的过程中也可能换图。重试发现变化时，不发设置确认，也不切换身份。
                if (previous?.avatar && !f.photo && changed(id)) {
                    const matches = await recheck(id);
                    if (this.abort.signal.aborted) return;
                    verifySaved();
                    if (!matches) throw new Error('avatarReview');
                }
            } catch (e) {
                watch?.stop();
                written ??= receipt.id;
                if (!stillSaved() || (!written && receipt.created)) keepConflict();
                if (written) {
                    // 原生资料已提交，头像待重试。草稿与基线一起刷新，避免重试覆盖其他位置改过的字段。
                    f.id = written;
                    if (f.photo) f.avatarUnconfirmed = true;
                    if (first) f.firstAfterEmpty = true;
                    if (e instanceof Error && e.message === 'defaultPending') f.retryDefault = true;
                    this.items = list();
                    const committed = this.items.find(item => item.id === written);
                    if (committed) {
                        f.base = committed;
                        f.user = copyProfile(committed.user);
                        f.world = committed.world;
                    }
                    this.draw(true);
                } else if (receipt.renamed && api().powerUserSettings.personas[receipt.renamed.id] === receipt.renamed.user.name) {
                    f.base = receipt.renamed;
                    this.dirty = draftChanged(f);
                    this.items = list();
                    this.draw(true);
                } else if (refreshing) this.updateEditor();
                throw e;
            }
            // 断网复制时可能连原头像也读不到。只对这类副本补查，设置保存成功不代表头像已存在。
            let incompleteCopy = false;
            if (f.settingsPending?.kind === 'copyWithoutAvatar' && !f.photo) {
                incompleteCopy = !await avatarExists(id).catch(() => false);
                if (this.abort.signal.aborted) return;
                verifySaved();
                if (incompleteCopy) use = false;
            }
            // 删空卡册时酒馆仍保留旧头像，而 persona-get 会把第一张新卡当成当前身份。
            let switchError: unknown, confirmed: boolean, active: string;
            try {
                if (use || (first && Object.keys(api().powerUserSettings.personas).length === 1)) {
                    try {
                        await activate(id, () => {
                            if (!stillSaved(true)) throw new Error('reviewChanges');
                            return !!sameChat?.();
                        });
                    } catch (error) {
                        if (!stillSaved()) keepConflict();
                        switchError = error;
                    }
                }
                // 即使切换聊天使身份切换中止，资料仍已提交，保留同一张卡的等待和重试。
                confirmed = await waitForSave(this, id);
                if (this.abort.signal.aborted) return;
                active = confirmed && use && !switchError && stillSaved(true) ? id : await current().catch(() => '');
                if (this.abort.signal.aborted) return;
                if (confirmed && avatar && changed(id)) {
                    if (!await recheck(id)) switchError ??= new Error('avatarReview');
                    if (this.abort.signal.aborted) return;
                }
            } finally {
                watch?.stop();
            }
            // 切换之后、回执之前也可能有其他编辑。保留最新详情，不能把别处的修改藏在已关闭的窗口后面。
            if (confirmed && use && !switchError && !stillSaved(true)) switchError = new Error('reviewChanges');
            const close = confirmed && use && !switchError;
            // 最后的异步查询也可能触发其他扩展的更新。核对、放下草稿和重绘要在同一轮完成。
            if (!stillSaved()) keepConflict();
            const record = owner(id);
            if (confirmed && record) pendingSaves.delete(record);
            this.releasePhoto();
            if (close) {
                this.dirty = false;
                this.modal.close();
                return;
            }
            showSaved(this, active, id, !!base, confirmed ? undefined : {
                kind: incompleteCopy ? 'copyWithoutAvatar' : 'settings', fields: edits.keys,
                ...(pendingBook && { book: pendingBook }),
                ...(avatar && { avatar }),
            });
            if (!confirmed) return;
            if (switchError) throw switchError;
            if (incompleteCopy) this.note(this.tr('copyPending'), true);
            else if (receipt.lateFailure) this.note(this.tr('nativeRefreshFailed'), true);
            else if (this.form.id === id) this.note(this.tr('saved') + ' · ' + this.form.user.name);
            else this.note(this.tr('missing'), true);
        }, 'save');
    }

    reviewRestored() {
        if (this.dirty) { this.note(this.tr('saveFirst'), true); return; }
        const { id, base } = this.form;
        if (!id || !this.fresh(base)) return;
        try {
            const accept = reviewRestore(api(), id);
            const detail = make('div', 'pmx-stack pmx-review');
            detail.append(make('p', 'pmx-warning', this.tr('reviewRestoreHint')),
                make('h4', 'pmx-person-heading', base.user.name + ' · ' + id));
            if (base.user.title) detail.append(make('p', '', base.user.title));
            detail.append(make('p', 'pmx-read', base.user.body || this.tr('placeholder')));
            if (base.world) detail.append(make('p', 'pmx-muted', base.world));
            this.confirm(this.tr('reviewRestore'), this.tr('restoreReviewed'), () => void this.task(async () => {
                if (this.dirty || this.form.id !== id || !this.fresh(base)) return;
                accept();
                this.refreshSaved();
                this.note(this.tr('restoreReviewedDone'));
            }), detail);
        } catch (error) { this.note(this.words.readable(error), true); }
    }

    export() {
        const { id, user, world } = this.form;
        if (!id || this.dirty) return;
        const selected = this.form.base;
        if (selected?.invalid) {
            this.note(this.tr('invalidProfile'), true);
            return;
        }
        if (!this.fresh(selected)) return;
        const host = api();
        try { guardRestore(host, id); }
        catch (error) { this.note(this.words.readable(error), true); return; }
        if (isRestoreConflict(host, id)) { this.note(this.tr('restoreConflict'), true); return; }
        const original = artwork(id);
        const art = original && { ...original, crop: { ...original.crop } };
        const pop = this.popup(this.tr('dual') + ' · ' + user.name, 'pmx-export');
        // 普通头像被同页替换后 URL 可以完全不变。监听从预览到编码完成，
        // 独立立绘则只核对它自己的来源。取消时不能留下监听器。
        let portraitChanged = false;
        const updated = (event: unknown) => {
            const target = typeof event === 'string' ? event : (event as { avatarId?: unknown } | null)?.avatarId;
            if (typeof target !== 'string' || target === id) portraitChanged = true;
        };
        const events = art || !host.eventSource?.on || !host.eventSource.removeListener ? [] :
            ['PERSONA_UPDATED', 'PERSONA_DELETED', 'PERSONA_CREATED']
            .map(key => host.eventTypes?.[key]).filter((key): key is string => !!key);
        const stopWatching = () => {
            for (const key of events.splice(0)) host.eventSource.removeListener(key, updated);
            this.abort.signal.removeEventListener('abort', stopWatching);
            pop.removeEventListener('close', stopWatching);
        };
        const verifyArtwork = () => {
            if (isRestoreConflict(api(), id)) throw new Error('restoreConflict');
            const overwritten = !art && this.overwrittenAvatar === id;
            if (!overwritten && !portraitChanged && sameArt(art, artwork(id))) return;
            if (overwritten) this.overwrittenAvatar = '';
            // 原版没有区分换头像和改正文。先报告明确的字段冲突，再请用户复核图片。
            if (!this.fresh(selected)) throw new Error('cancel');
            this.refreshSaved();
            throw new Error('stalePortrait');
        };
        const desc = make('div', 'pmx-stack');
        desc.append(make('p', '', this.tr('dualDetail')), make('p', 'pmx-muted', this.tr(art ? 'exportArt' : 'exportHelp')));
        const check = make('input');
        check.type = 'checkbox';
        const cover = make('input');
        cover.type = 'checkbox';
        if (art?.scaled) {
            const size = make('label', 'pmx-option');
            size.append(cover, make('span', '', this.tr('smallerArt')));
            desc.append(size);
        }
        const include = (key: 'exportNotes' | 'exportTags', enabled: boolean) => {
            const input = make('input');
            input.type = 'checkbox';
            input.checked = enabled;
            if (enabled) {
                const control = make('label', 'pmx-option');
                control.append(input, make('span', '', this.tr(key)));
                desc.append(control);
            }
            return input;
        };
        const notes = include('exportNotes', !!user.notes);
        const tags = include('exportTags', !!user.tags?.length);
        if (host.characterCards?.import && mayRenameCharacter(user.name)) {
            desc.append(make('p', 'pmx-warning', this.tr('characterNameRisk')));
        }
        let snapshot: Book | undefined;
        const aiTitle = world && host.characterCards?.import ? bookTicket(world, 'AI').name : '';
        const deliver = (asCharacter: boolean) => {
            if (!pop.open || this.loading || (check.checked && !snapshot)) return;
            const book = check.checked && snapshot ? (asCharacter ? { ...snapshot, name: aiTitle } : snapshot) : undefined;
            const person = shareProfile(user, notes.checked, tags.checked);
            pop.removeEventListener('close', stopWatching);
            pop.close();
            void this.task(async () => {
                if (!this.fresh(selected)) return;
                verifyArtwork();
                const checkIdle = () => {
                    if (asCharacter && api().isGenerating?.()) throw new Error('characterBusy');
                };
                checkIdle();
                const { png } = await this.read(async signal => {
                    if (book && !stillBound(id, world)) throw new Error('changedBook');
                    const image = art ? await readArtwork(art, signal, cover.checked) : await loadPortrait(id, signal);
                    if (signal.aborted) throw new Error('cancel');
                    if (book && !stillBound(id, world)) throw new Error('changedBook');
                    verifyArtwork();
                    try {
                        return await work({ kind: 'save', image, fullResolution: !!art, person,
                            ...(art && { expectedSize: exportArt(art, cover.checked).expectedSize }), ...(book && { book }) }, signal);
                    } catch (e) {
                        if (art?.scaled && !cover.checked && e instanceof Error && e.message === 'tooLarge') {
                            throw new Error('artExportLarge');
                        }
                        throw e;
                    }
                });
                if (book && !stillBound(id, world)) throw new Error('changedBook');
                if (!this.fresh(selected)) return;
                verifyArtwork();
                if (asCharacter) {
                    // 读图或编码过程中也可能开始生成。原版在这种情况下不会发送入库请求。
                    checkIdle();
                    const file = new File([png], fileLabel(user.name), { type: 'image/png' });
                    const result = await host.characterCards?.import([file]).catch(() => undefined);
                    if (!result?.length) {
                        uncertainImports.add(id);
                        throw new Error('characterUnknown');
                    }
                    uncertainImports.delete(id);
                    this.modal.close();
                    return;
                }
                downloadFile(png, fileLabel(user.name));
                this.note(this.tr('downloaded'));
            }).finally(stopWatching);
        };
        const bar = make('div', 'pmx-line pmx-end pmx-wrap');
        const local = button(this.tr('toLibrary'), () => {
            if (uncertainImports.has(id)) this.confirm(this.tr('characterRetry'), this.tr('checkedRetry'), () => deliver(true));
            else deliver(true);
        }, 'plus');
        local.title = this.tr('toLibraryInfo');
        const download = button(this.tr('download'), () => deliver(false), 'download', 'pmx-primary');
        if (host.characterCards?.import) bar.append(local);
        bar.append(download);
        if (world) {
            const control = make('label', 'pmx-option');
            control.append(check, make('span', '', this.tr('exportBook') + ' · ' + world));
            const stats = make('span', 'pmx-muted', this.tr('bookPrivacy'));
            desc.append(control, stats);
            let pending: AbortController | undefined;
            const clear = () => {
                pending?.abort();
                pending = undefined;
                snapshot = undefined;
                download.disabled = local.disabled = false;
                stats.textContent = this.tr('bookPrivacy');
            };
            // 只导出本次确认的快照，弹窗关闭后不保留书。其他来源修改同名书则重新确认。
            const pause = (message: string) => {
                clear();
                // 勾选过书后，失效或读取失败不能悄悄退回无书导出。由用户决定是否取消勾选。
                download.disabled = local.disabled = true;
                stats.textContent = message;
            };
            const changed = (name?: string) => {
                if ((name && name !== world) || !check.checked) return;
                pause(this.tr('changedBook'));
            };
            const event = host.eventTypes?.WORLDINFO_UPDATED;
            if (event) host.eventSource.on(event, changed);
            const dispose = () => {
                clear();
                if (event) host.eventSource.removeListener(event, changed);
                pop.removeEventListener('close', dispose);
                this.abort.signal.removeEventListener('abort', dispose);
            };
            this.abort.signal.addEventListener('abort', dispose, { once: true });
            pop.addEventListener('close', dispose, { once: true });
            check.onchange = () => {
                clear();
                if (!check.checked) return;
                stats.textContent = this.tr('workingBook');
                download.disabled = local.disabled = true;
                const run = pending = new AbortController();
                void boundedRead(run, signal => readBook(world, signal)).then(book => {
                    if (pending !== run || !pop.open) return;
                    if (!stillBound(id, world)) { changed(); return; }
                    snapshot = book;
                    const count = book.entries.length;
                    stats.textContent = count + ' ' + this.tr(count === 1 ? 'entry' : 'entries') + ' · ' + this.tr('bookPrivacy');
                    if (aiTitle) stats.textContent += ' ' + this.tr('aiBook') + ' · ' + aiTitle;
                }).catch(reason => {
                    if (pending !== run || !pop.open) return;
                    const reasonText = reason instanceof Error && reason.message === 'tooMuchText'
                        ? this.tr('bookEntryLimit') : this.words.readable(reason);
                    pause(reasonText + ' ' + this.tr('retryBook'));
                }).finally(() => {
                    if (pending !== run) return;
                    pending = undefined;
                    download.disabled = local.disabled = false;
                });
            };
        }
        pop.append(desc, bar);
        pop.showModal();
        if (events.length) {
            for (const key of events) host.eventSource.on(key, updated);
            this.abort.signal.addEventListener('abort', stopWatching, { once: true });
            pop.addEventListener('close', stopWatching, { once: true });
        }
    }
}
