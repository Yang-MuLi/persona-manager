import { activate, api, bindNewBook, confirmBook, current, duplicate, favoriteIds, forgetFavorite, list, loadPortrait, portrait,
    preferences, readBook, remove, sameProfile, stillBound, storePerson, toggleLock, validatePerson, type Item, type Lock } from './host.js';
import { button, downloadFile, make } from './dom.js';
import { artUrl, artwork, confirmAvatar, linkArtwork, prepareSource, readArtwork, storeWithArtwork, type DraftArt } from './art.js';
import { boundedRead, work } from './jobs.js';
import type { Label, Translations } from './labels.js';
import { normalizeBook, orientBook, uniqueBook, type Book } from './lore.js';
import { emptyProfile, fileLabel, selectText, turn, type Extract, type Profile } from './profile.js';
import { drawEditor, drawList, drawToolbar } from './views.js';

export type Draft = {
    id: string | null;
    base: Pick<Item, 'user' | 'world'>;
    user: Profile;
    world: string;
    photo: Blob | null;
    art?: DraftArt;
    preview: string;
    source?: Extract;
    book?: Book;
    pendingWorld?: string;
    embed: boolean;
    swap: boolean;
    withPersonality: boolean;
    extractedBody?: string;
    fromAvatar?: string;
    notesOpen?: boolean;
};

function getPageSize() {
    const n = preferences().perPage ?? Number(api().accountStorage?.getItem('Personas_PerPage'));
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
    const base = item ?? { user: emptyProfile(), world: '' };
    return {
        id: item?.id ?? null, base, user: copyProfile(base.user),
        world: base.world, photo: null, preview: '',
        swap: true, withPersonality: true, embed: false,
    };
}

export function draftChanged(f: Draft) {
    if (f.photo || f.art || f.source || f.book || f.pendingWorld || f.world !== f.base.world) return true;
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
    grid = preferences().grid ?? (api().accountStorage?.getItem('Personas_GridView') !== 'false');
    filter = '';
    starred = false;
    // 空数组表示不限标签，null 专门筛出没有标签的人设。
    tagFilter: string[] | null = [];
    page = 0;
    pageSize = getPageSize();
    order: 'asc' | 'desc' = api().powerUserSettings.persona_sort_order === 'desc' ? 'desc' : 'asc';
    loading = false;
    dirty = false;
    active = '';
    items: Item[] = [];
    form = draft();
    mobileDetail = false;
    private timer = 0;
    private reading: AbortController | undefined;
    private gallery?: ReturnType<typeof drawList>;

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
        this.modal.onclose = () => {
            this.abort.abort();
            this.gallery?.dispose();
            clearTimeout(this.timer);
            this.releasePhoto();
            this.modal.remove();
        };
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
        // 控件被禁用或移除时，键盘事件有时落在 body。仅在本窗口独占弹层时兜底。
        window.addEventListener('keydown', e => {
            if (e.key !== 'Escape' || e.target !== document.body || !this.modal.open ||
                document.querySelector('dialog[open]:not(#pmx-window)')) return;
            e.stopPropagation();
            escapeKey(e, () => this.close());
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
                if (!e.dataTransfer?.types.includes('Files')) return;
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
        try { this.active = await current(); }
        catch { this.note(this.tr('hostVersion'), true); }
        if (signal.aborted) return;
        this.form = draft(this.items.find(i => i.id === this.active) ?? this.items[0]);
        this.draw();
        ready = true;
        if (pending) { drop(pending); pending = undefined; }
        if (matchMedia('(min-width: 721px)').matches) this.panel.querySelector<HTMLInputElement>('input[type=search]')?.focus();
    }

    note(message: string, error = false) {
        clearTimeout(this.timer);
        this.alert.textContent = message;
        this.alert.classList.toggle('pmx-bad', error);
        this.alert.hidden = false;
        this.timer = window.setTimeout(() => { this.alert.hidden = true; }, error ? 6500 : 2300);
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
            this.reading = undefined;
            this.abort.signal.removeEventListener('abort', cancel);
        }
    }

    async task<T>(action: () => Promise<T>): Promise<T | undefined> {
        if (this.loading || this.abort.signal.aborted) return;
        this.loading = true;
        // inert 会让焦点退到页面上，读取期间 Esc 也需要能到达主对话框。
        if (this.panel.contains(document.activeElement)) this.modal.focus({ preventScroll: true });
        this.panel.inert = true;
        this.modal.classList.add('pmx-busy');
        try { return await action(); }
        catch (reason) {
            if (!this.abort.signal.aborted && !(reason instanceof Error && reason.message === 'cancel')) {
                this.note(this.words.readable(reason), true);
            }
        } finally {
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
        this.panel.replaceChildren(drawToolbar(this), this.gallery.root, drawEditor(this));
        this.restoreFocus();
    }

    returnToGallery() {
        this.mobileDetail = false;
        this.modal.classList.remove('pmx-detail');
        // 手机详情页里的卡册没有布局盒。返回后才能恢复视口。
        this.gallery?.restoreScroll();
    }

    resumeDraft() {
        // 没保存的新卡还没有 ID。直接显示原编辑区，保留选区、照片与未完成的修改。
        this.mobileDetail = true;
        this.modal.classList.add('pmx-detail');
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
        this.panel.querySelector('.pmx-editor')?.replaceWith(drawEditor(this));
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

    async chooseLanguage(choice: string) {
        if (!this.alert.hidden && (this.alert.textContent === this.tr('langFail') || this.alert.textContent === this.tr('langTemporary'))) {
            clearTimeout(this.timer);
            this.alert.hidden = true;
        }
        await this.task(async () => {
            const previous = this.language;
            const saved = await this.words.choose(choice, api().getCurrentLocale() || navigator.language, this.abort.signal);
            if (this.abort.signal.aborted) return;
            if (previous !== this.language) {
                const top = this.panel.querySelector('.pmx-scroll')?.scrollTop;
                const body = this.panel.querySelector<HTMLTextAreaElement>('#pmx-description');
                const bodyTop = body?.scrollTop ?? 0;
                const advanced = this.panel.querySelector<HTMLDetailsElement>('.pmx-advanced')?.open;
                this.refreshButtons();
                this.draw(true);
                if (advanced) this.panel.querySelector('.pmx-advanced')?.setAttribute('open', '');
                const next = this.panel.querySelector<HTMLTextAreaElement>('#pmx-description');
                if (body && next) {
                    next.setSelectionRange(body.selectionStart, body.selectionEnd, body.selectionDirection);
                    next.scrollTop = bodyTop;
                }
                if (top) this.panel.querySelector('.pmx-scroll')?.scrollTo(0, top);
            }
            if (!saved) this.note(this.tr('langTemporary'), true);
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

    lock(id: string, type: Lock) {
        const apply = () => void this.task(async () => {
            await toggleLock(id, type);
            this.updateList(true);
        });
        if (type === 'default' || type === 'character') {
            this.confirm(this.tr(type === 'default' ? 'confirmDefault' : 'confirmCharacter'), this.tr('apply'), apply);
        } else apply();
    }

    manage(id: string, action: 'copy' | 'remove') {
        if (this.dirty) { this.note(this.tr('saveFirst'), true); return; }
        void this.task(async () => {
            let target: string | undefined;
            if (action === 'copy') {
                target = await duplicate(id);
                linkArtwork(target, artwork(id));
                this.note(this.tr('savedCopy'));
            } else {
                if (!await remove(id)) return;
                this.favorite.delete(id);
                linkArtwork(id);
                // 宿主可能已经发过删除事件。只在旧版本没有通知时补一次清理。
                forgetFavorite(id);
            }
            this.items = list();
            this.active = await current();
            target ??= this.active;
            this.filter = '';
            this.starred = false;
            this.tagFilter = [];
            this.page = 0;
            this.form = draft(this.items.find(item => item.id === target) ?? this.items[0]);
            this.mobileDetail = true;
            this.draw();
        });
    }

    confirm(message: string, action: string, then: () => void, extra?: HTMLElement) {
        if (this.loading) return;
        const pop = make('dialog', 'pmx-pop');
        pop.setAttribute('aria-label', message);
        const bar = make('div', 'pmx-line pmx-end');
        const no = button(this.tr('cancel'), () => pop.close());
        const yes = button(action, () => { pop.close(); then(); }, undefined, 'pmx-primary');
        bar.append(no, yes);
        pop.append(make('h3', '', message));
        if (extra) pop.append(extra);
        pop.append(bar);
        this.modal.append(pop);
        pop.onclose = () => pop.remove();
        pop.showModal();
        no.focus();
    }

    guard(action: () => void) {
        if (this.loading) return;
        if (this.dirty) this.confirm(this.tr('discard'), this.tr('discardYes'), action);
        else action();
    }

    close() {
        if (this.reading) { this.reading.abort(); return; }
        this.guard(() => this.modal.close());
    }
    releasePhoto() {
        if (this.form.preview) URL.revokeObjectURL(this.form.preview);
        if (this.form.art) URL.revokeObjectURL(this.form.art.url);
    }

    select(item?: Item) {
        const go = () => {
            const hadArt = !!this.form.art;
            this.releasePhoto();
            this.form = draft(item);
            this.dirty = false;
            this.mobileDetail = true;
            if (hadArt) this.draw(true);
            else this.updateEditor();
        };
        if (item && this.form.id === item.id) this.resumeDraft();
        else this.guard(go);
    }

    switchTo(item: Item) {
        this.guard(() => void this.task(async () => {
            if (item.id !== this.active) await activate(item.id);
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
            this.releasePhoto();
            this.form = {
                ...draft(), source, extractedBody: body, withPersonality, user: { ...copyProfile(source.profile), body },
                ...(fromAvatar ? { fromAvatar } : {}),
                photo: result.png, preview: URL.createObjectURL(result.png),
            };
            if (result.artwork) {
                const { image, preview, width, height, crop } = result.artwork;
                this.form.art = {
                    source: { image, preview, width, height, format: 'png' }, crop, url: URL.createObjectURL(preview),
                };
            }
            if (source.book) this.form.book = source.book;
            this.dirty = true;
            this.mobileDetail = true;
            if (hadArt || this.form.art) this.draw(true);
            else this.updateEditor();
        }));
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
        const data = await this.task(async () => {
            const prepare = async () => {
                if (!file && form.art) return form.art.source;
                const image = file ?? existing;
                if (!image) throw new Error('artMissing');
                return this.read(signal => prepareSource(image, signal));
            };
            const [source, picker] = await Promise.all([prepare(), import('./crop.js')]);
            return { source, picker };
        });
        if (!data || this.abort.signal.aborted || this.form !== form) return;
        const { source, picker } = data;
        const url = URL.createObjectURL(source.preview);
        try {
            const crop = await picker.chooseCrop(this, { url, width: source.width, height: source.height },
                file ? undefined : form.art?.crop ?? existing?.crop);
            if (!crop || this.abort.signal.aborted || this.form !== form) return;
            await this.task(async () => {
                const { png } = await this.read(signal => work({ kind: 'crop', image: source.image, crop, nativeFrame: true }, signal));
                if (this.abort.signal.aborted || this.form !== form) return;
                this.releasePhoto();
                if (fresh) this.form = draft();
                this.form.art = { source, crop, url };
                this.form.photo = png;
                this.form.preview = URL.createObjectURL(png);
                this.dirty = true;
                this.mobileDetail = true;
                this.draw(true);
            });
        } catch (e) {
            if (!this.abort.signal.aborted) this.note(this.words.readable(e), true);
        } finally {
            if (this.form.art?.url !== url) URL.revokeObjectURL(url);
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
            this.form.embed = true;
            this.dirty = true;
            this.mobileDetail = true;
            this.updateEditor();
        });
    }

    suggestedName(names: string[]) {
        return uniqueBook(this.form.book?.name || this.form.user.name, names);
    }

    save(use: boolean) {
        void this.task(async () => {
            const f = this.form;
            validatePerson(f.user);
            const base = f.id ? this.items.find(item => item.id === f.id) : undefined;
            if (f.id && !base) throw new Error('missing');
            const refreshing = Boolean((f.book && f.embed) || f.pendingWorld);
            let id: string;
            let written: string | undefined;
            try {
                if (f.book && f.embed) {
                    const incoming = f.swap && f.source?.book === f.book ? orientBook(f.book, turn) : f.book;
                    await bindNewBook(incoming, name => {
                        // 写入成功与列表刷新是两步。收到写入确认就记住书名，重试不能再次创建。
                        f.world = f.pendingWorld = name;
                        f.embed = false;
                        delete f.book;
                        if (f.source) delete f.source.book;
                    });
                } else if (f.pendingWorld && f.pendingWorld === f.world) {
                    await confirmBook(f.world);
                }
                delete f.pendingWorld;
                id = await storeWithArtwork(f.art, async () => {
                    written = await storePerson(f.id, f.user, f.world, f.photo, base);
                    if (f.photo) await confirmAvatar(written, f.preview, f.art ? undefined : f.photo);
                    return written;
                });
            } catch (e) {
                if (written) {
                    // 原生资料已提交，头像待重试。草稿与基线一起刷新，避免重试覆盖其他位置改过的字段。
                    f.id = written;
                    this.items = list();
                    const committed = this.items.find(item => item.id === written);
                    if (committed) {
                        f.base = committed;
                        f.user = copyProfile(committed.user);
                        f.world = committed.world;
                    }
                    this.draw(true);
                } else if (refreshing) this.updateEditor();
                throw e;
            }
            this.releasePhoto();
            this.dirty = false;
            if (!base) {
                this.filter = '';
                this.starred = false;
                this.tagFilter = [];
                this.page = 0;
            }
            let switched = false;
            try {
                if (use) {
                    await activate(id);
                    switched = true;
                    this.modal.close();
                }
            } finally {
                // 成功切换后窗口会直接关闭。切换失败则显示已保存的记录，避免重试新建。
                if (!switched && !this.abort.signal.aborted) {
                    this.items = list();
                    this.form = draft(this.items.find(item => item.id === id));
                    this.active = await current().catch(() => '');
                    this.draw(!!base, id);
                }
            }
            if (!use) this.note(this.tr('saved') + ' · ' + f.user.name);
        });
    }

    export() {
        const { id, user, world } = this.form;
        if (!id || this.dirty) return;
        if (this.items.find(item => item.id === id)?.invalid) {
            this.note(this.tr('invalidProfile'), true);
            return;
        }
        const art = artwork(id);
        const pop = this.popup(this.tr('dual') + ' · ' + user.name, 'pmx-export');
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
        const host = api();
        let snapshot: Book | undefined;
        const deliver = (asCharacter: boolean) => {
            if (check.checked && !snapshot) return;
            const book = check.checked ? snapshot : undefined;
            const person = shareProfile(user, notes.checked, tags.checked);
            pop.close();
            void this.task(async () => {
                const { png } = await this.read(async signal => {
                    if (book && !stillBound(id, world)) throw new Error('changedBook');
                    const image = art ? await readArtwork(art, signal, cover.checked) : await loadPortrait(id, signal);
                    try {
                        return await work({ kind: 'save', image, fullResolution: !!art, person, ...(book ? { book } : {}) }, signal);
                    } catch (e) {
                        if (art?.scaled && !cover.checked && e instanceof Error && e.message === 'tooLarge') {
                            throw new Error('artExportLarge');
                        }
                        throw e;
                    }
                });
                if (book && !stillBound(id, world)) throw new Error('changedBook');
                if (asCharacter) {
                    const file = new File([png], fileLabel(user.name), { type: 'image/png' });
                    const result = await host.characterCards?.import([file]).catch(() => undefined);
                    if (!result?.length) throw new Error('characterFail');
                    this.modal.close();
                    return;
                }
                downloadFile(png, fileLabel(user.name));
                this.note(this.tr('downloaded'));
            });
        };
        const bar = make('div', 'pmx-line pmx-end pmx-wrap');
        const local = button(this.tr('toLibrary'), () => deliver(true), 'plus');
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
                }).catch(reason => {
                    if (pending !== run || !pop.open) return;
                    const reasonText = this.tr(reason instanceof Error && reason.message === 'readTimeout' ? 'readTimeout' : 'missingBook');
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
    }
}
