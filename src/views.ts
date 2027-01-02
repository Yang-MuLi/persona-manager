import { button, icon, make } from './dom.js';
import { artThumbUrl, artwork, artUrl } from './art.js';
import { api, favoriteIds, hasSameName, linkedPreferences, linkFlags, portrait, remember, sameNameNumbers, setSort, worlds, type Item } from './host.js';
import { actions, bookButton, editorTools, reviewExtras, stateIcons, tools } from './management.js';
import { hasPendingExtras, isRestoreConflict } from './connections.js';
import type { Label } from './labels.js';
import type { Library } from './library.js';
import type { Book } from './lore.js';
import { characterCount, hasOtherMacros, notesLimit, selectText, tagKey, turn } from './profile.js';

function field(name: string, control: HTMLElement, cls = '') {
    const wrap = make('label', 'pmx-field ' + cls);
    wrap.append(make('span', '', name), control);
    return wrap;
}

function choice(name: string, checked: boolean, onChange: (input: HTMLInputElement) => void, disabled = false) {
    const wrap = make('label', 'pmx-option');
    const cb = make('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.disabled = disabled;
    cb.onchange = () => onChange(cb);
    wrap.append(cb, make('span', '', name));
    return wrap;
}

function picture(src: string, lazy = false, lowPriority = false) {
    const img = make('img');
    img.alt = '';
    img.decoding = 'async';
    if (lazy) img.loading = 'lazy';
    if (lowPriority) img.fetchPriority = 'low';
    img.onerror = () => { img.hidden = true; };
    if (src) img.src = src;
    return img;
}

function languageMenu(s: Library) {
    const wrap = make('div', 'pmx-language');
    const caption = s.tr('language');
    const menu = make('div', 'pmx-languages');
    menu.id = 'pmx-languages';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', caption);
    const trigger = button(caption, () => menu.hidden ? open() : close(), 'globe', 'pmx-lang pmx-ghost', true);
    trigger.append(icon('caret'));
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-controls', menu.id);
    trigger.setAttribute('aria-expanded', 'false');
    wrap.append(trigger, menu);

    function outside(e: Event) {
        if (e.target instanceof Node && !wrap.contains(e.target)) close();
    }
    function close() {
        s.modal.removeEventListener('pointerdown', outside, true);
        s.modal.removeEventListener('focusin', outside, true);
        trigger.setAttribute('aria-expanded', 'false');
        menu.hidden = true;
        menu.onkeydown = null;
        menu.replaceChildren();
    }
    function open() {
        const choices = [{ id: 'auto', name: s.tr('follow') }, ...s.words.entries];
        menu.append(make('div', 'pmx-lang-title', caption));
        const rows = choices.map(({ id, name }) => {
            const selected = id === s.words.choice;
            const row = button(name, () => {
                close();
                trigger.focus({ preventScroll: true });
                void s.chooseLanguage(id);
            }, undefined, 'pmx-ghost');
            row.tabIndex = -1;
            row.setAttribute('role', 'menuitemradio');
            row.setAttribute('aria-checked', String(selected));
            if (id !== 'auto') row.lang = id;
            row.querySelector('span')!.dir = 'auto';
            if (selected) row.append(icon('check'));
            menu.append(row);
            return row;
        });
        trigger.setAttribute('aria-expanded', 'true');
        menu.hidden = false;
        s.modal.addEventListener('pointerdown', outside, true);
        s.modal.addEventListener('focusin', outside, true);
        rows[choices.findIndex(c => c.id === s.words.choice)]?.focus();
        menu.onkeydown = e => {
            const n = rows.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === 'Tab' || e.key === 'Escape') {
                if (e.key === 'Escape') e.preventDefault();
                close();
                trigger.focus({ preventScroll: true });
                return;
            }
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1
                : e.key === 'ArrowUp' ? n - 1 : e.key === 'ArrowDown' ? n + 1 : null;
            if (next === null) return;
            e.preventDefault();
            rows[(next + rows.length) % rows.length]?.focus();
        };
    }
    trigger.onkeydown = e => {
        if (menu.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            open();
        }
    };
    return wrap;
}

export function drawToolbar(s: Library) {
    const head = make('header', 'pmx-head');
    const brand = make('div', 'pmx-brand');
    const short = make('strong', 'pmx-short', s.tr('profile'));
    brand.append(icon('mark'), make('strong', 'pmx-full', s.tr('brand')), short);
    const back = button(s.tr('back'), () => {
        s.returnToGallery();
    }, 'prev', 'pmx-back pmx-ghost', true);
    const add = button(s.tr('create'), () => s.select(), 'plus', 'pmx-new');
    const open = button(s.tr('import'), () => s.pick('image/png,.png', f => s.openCard(f)), 'upload', 'pmx-primary pmx-import');
    const fromList = button(s.tr('fromLibrary'), () => void s.openDirectory(), 'mark', 'pmx-primary pmx-from', true);
    const imports = make('div', 'pmx-import-group');
    imports.append(open, fromList);
    const settings = button(s.tr('tools'), () => tools(s), 'tools', 'pmx-ghost pmx-settings-open', true);
    head.append(back, brand, add, imports, settings, languageMenu(s), button(s.tr('close'), () => s.close(), 'close', 'pmx-ghost', true));
    return head;
}

const compareNames = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
export { sameNameNumbers, hasSameName } from './host.js';

// textarea 只读出 LF。还原最后一处修改时连原始换行一起还原，避免改称号也重写正文。
export function textReader(original = '') {
    const displayed = original.replace(/\r\n?/g, '\n');
    return (value: string) => value === displayed ? original : value;
}

// 列表中的 46px 小头像走酒馆缩略图。网格对自定义立绘优先用 420px WebP 缩略图，无自定义立绘时保留清晰原图。
function coverImage(s: Library, id: string, context: ReturnType<typeof api>, lazy?: IntersectionObserver) {
    const saved = artwork(id, linkedPreferences(id, context).illustrations ?? null);
    const native = portrait(id);
    const thumb = !s.grid && portrait(id, true, context);
    const staged = s.form.id === id ? s.form.art : undefined;
    // 封面缺失时只回退到原生头像，避免滚动卡册时自动解码大幅原件。
    const candidates = s.grid
        ? [staged?.url, saved && artThumbUrl(saved), saved && artUrl(saved, true), native]
        : [staged && s.form.preview, thumb !== native && thumb, native];
    const links = candidates.filter((url, index, list): url is string => !!url && list.indexOf(url) === index);
    const image = picture('', true, true);
    if (s.grid && lazy && !staged) {
        image.dataset.cover = links[0]!;
        lazy.observe(image);
    } else image.src = links[0]!;
    let position = 0;
    image.onerror = () => {
        const next = links[++position];
        if (next) image.src = next;
        else image.hidden = true;
    };
    return image;
}

function tile(s: Library, item: Item, context: ReturnType<typeof api>, number?: string, lazy?: IntersectionObserver) {
    const { id, user } = item;
    const labels = user.tags?.slice(0, 2).join(' · ') ?? '';
    const subtitle = number ? [number, user.title || item.world || labels].filter(Boolean).join(' · ') : user.title || labels;
    const name = number ? user.name + ' · ' + subtitle : user.name;
    const tile = make('article', 'pmx-tile');
    tile.classList.toggle('is-selected', id === s.form.id);
    const select = button('', () => s.select(item), undefined, 'pmx-tile-body', true);
    select.classList.remove('pmx-icon');
    select.setAttribute('aria-pressed', String(id === s.form.id));
    const cover = make('div', 'pmx-cover');
    cover.append(icon('user'), coverImage(s, id, context, lazy));
    const caption = make('div', 'pmx-caption');
    caption.append(make('strong', '', user.name));
    if (subtitle) caption.append(make('span', '', subtitle));
    select.append(cover, caption);
    select.title = [user.name, subtitle, user.tags && labels !== subtitle ? user.tags.join(' · ').slice(0, 160) : '',
        user.body.slice(0, 220)].filter(Boolean).join('\n');
    const pin = button('', () => {
        if (!s.fresh(item)) return;
        // 原生覆盖人设可能已经清掉它的收藏。只把这次点击合入最新列表。
        const latest = new Set(favoriteIds());
        const stale = latest.size !== s.favorite.size || [...latest].some(key => !s.favorite.has(key));
        const add = !s.favorite.has(id);
        if (latest.has(id) !== add) {
            if (add) latest.add(id);
            else latest.delete(id);
            try { remember({ favorites: [...latest] }, id); }
            catch (error) { s.note(s.words.readable(error), true); return; }
        }
        s.favorite.clear();
        for (const key of latest) s.favorite.add(key);
        if (s.starred || stale) s.updateList(true, 'favorite');
        else updateStar();
    }, 'star', 'pmx-pin', true);
    function updateStar() {
        const on = s.favorite.has(id);
        pin.title = s.tr(on ? 'removeStar' : 'addStar') + ' · ' + name;
        pin.setAttribute('aria-label', pin.title);
        pin.setAttribute('aria-pressed', String(on));
    }
    updateStar();
    const use = button('', () => s.switchTo(item), undefined, 'pmx-switch', true);
    let marks: HTMLElement | null;
    let flags: ReturnType<typeof linkFlags> | undefined;
    const updateLocks = (ctx: ReturnType<typeof api>) => {
        const next = linkFlags(id, ctx);
        if (flags && flags.chat === next.chat && flags.default === next.default && flags.character === next.character) return;
        flags = next;
        marks?.remove();
        marks = stateIcons(s, next);
        if (marks) cover.append(marks);
    };
    const updateActive = (ctx: ReturnType<typeof api>) => {
        const active = s.active === id;
        tile.classList.toggle('is-active', active);
        select.setAttribute('aria-label', s.tr('cardView') + ' · ' + name + (number && active ? ' · ' + s.tr('active') : ''));
        if (active && document.activeElement === use) select.focus({ preventScroll: true });
        use.disabled = active;
        use.title = s.tr(active ? 'active' : 'use') + ' · ' + name;
        use.setAttribute('aria-label', use.title);
        use.replaceChildren(icon(active ? 'check' : 'swap'));
        updateLocks(ctx);
    };
    updateActive(context);
    const view = button(s.tr('viewArt') + ' · ' + name, () => s.showArtwork(id), 'expand', 'pmx-view-art', true);
    tile.append(select, pin, view, use);
    return { root: tile, updateActive, updateLocks };
}

// 搜索只保留当前筛选的一组索引。长正文按总字数分批，给输入法和滚动让出主线程。
type Hit = { item: Item; score: number };
const searchOptions = {
    keys: ['user.name', 'user.title', 'user.body', 'user.tags', 'user.notes'], threshold: .2,
    ignoreLocation: true, useExtendedSearch: true, shouldSort: false, includeScore: true,
};

// 酒馆的 Fuse 7.1 对不超过 32 个码元的普通词按编辑距离计分，空格分词要命中同一字段。
// 最多允许 k 次编辑时，切成 k+1 段至少有一段完整保留。这里只排除不可能命中的字段，
// 匹配、分数和顺序仍由 Fuse 决定。超长词会在 Fuse 内部分块，和扩展语法一起走原路径。
function candidateFields(text: string) {
    if (text.length > 32 || !/^[a-z0-9\u3400-\u9fff]+(?: +[a-z0-9\u3400-\u9fff]+)*$/.test(text)) return;
    const terms = text.split(/ +/).map(word => {
        const count = 1 + Math.floor(word.length * searchOptions.threshold);
        return Array.from({ length: count }, (_, i) =>
            word.slice(i * word.length / count, (i + 1) * word.length / count));
    });
    const fold = /[a-z]/.test(text);
    const contains = (value: string) => {
        if (fold) value = value.toLowerCase();
        return terms.every(parts => parts.some(part => value.includes(part)));
    };
    return ({ user }: Item, path: string[]) => {
        const value = user[path[1] as keyof Item['user']];
        if (Array.isArray(value)) return value.filter(contains);
        return typeof value === 'string' && contains(value) ? value : undefined;
    };
}

// 纯 ASCII 和常用汉字不需要重新组合。只为拼写发生变化的字段建立 NFC 搜索副本。
const searchText = (value: string) => /[^\x00-\x7f\u3400-\u9fff]/.test(value) ? value.normalize('NFC') : value;
function searchRow(item: Item, originals: WeakMap<Item, Item>) {
    const { user } = item;
    let copy: Item['user'] | undefined;
    for (const key of ['name', 'title', 'body', 'notes'] as const) {
        const raw = user[key];
        if (!raw) continue;
        const value = searchText(raw);
        if (value !== raw) (copy ??= { ...user })[key] = value;
    }
    if (user.tags?.some(tag => tag !== searchText(tag))) {
        (copy ??= { ...user }).tags = user.tags.map(searchText);
    }
    if (!copy) return item;
    const row = { ...item, user: copy };
    originals.set(row, item);
    return row;
}

// 其它扩展可以换掉 Fuse 或原地改默认参数。逐项比较，连自定义取值函数也按引用核对。
function fuseKey() {
    const Fuse = globalThis.window?.SillyTavern?.libs?.Fuse;
    return [Fuse, Fuse?.version, ...Object.entries(Fuse?.config ?? {}).flat()];
}
function sameFuse(key: unknown[]) {
    const now = fuseKey();
    return now.length === key.length && now.every((entry, i) => entry === key[i]);
}

export function gallerySearch(items: Item[], byName = false, snapshot?: Album) {
    const key = fuseKey();
    type Batch = { rows: Item[]; weight: number; ready?: boolean; engine?: { search(text: string): Hit[] } };
    const batches: Batch[] = [];
    const originals = new WeakMap<Item, Item>();
    let start = 0, weight = 0;
    for (let i = 0; i < items.length; i++) {
        const { name, title, body, notes, tags } = items[i]!.user;
        const size = name.length + title.length + body.length + (notes?.length ?? 0)
            + (tags?.reduce((n, tag) => n + tag.length, 0) ?? 0);
        if (i > start && (weight + size > 80000 || i - start >= 500)) {
            batches.push({ rows: items.slice(start, i), weight });
            start = i;
            weight = 0;
        }
        weight += size;
    }
    if (start < items.length) batches.push({ rows: start ? items.slice(start) : items, weight });
    const run = async (text: string, active: () => boolean, simple = false): Promise<Item[] | undefined> => {
        if (!text) return items;
        text = text.normalize('NFC');
        const Fuse = simple || text.length > 256 ? undefined : window.SillyTavern.libs?.Fuse;
        const literalTerm = Fuse ? '' : text.toLocaleLowerCase();
        const getFn = Fuse?.version === '7.1.0' && !Fuse.config?.ignoreDiacritics ? candidateFields(text) : undefined;
        const filtered = getFn ? { ...searchOptions, getFn } : undefined;
        const hits: Hit[] = [];
        const plain: Item[] = [];
        let started = performance.now();
        for (const batch of batches) {
            if (!active()) return;
            if (!batch.ready) {
                batch.rows = batch.rows.map(item => searchRow(item, originals));
                batch.ready = true;
            }
            if (Fuse) {
                try {
                    const engine = filtered && batch.weight >= 8000 ? new Fuse(batch.rows, filtered)
                        : batch.engine ??= new Fuse(batch.rows, searchOptions);
                    hits.push(...engine.search(text));
                } catch {
                    // 宿主不支持扩展查询时，整个结果退回普通匹配，避免混用两种排序。
                    return run(text, active, true);
                }
            } else {
                for (const item of batch.rows) if (literal(item, literalTerm)) plain.push(originals.get(item) ?? item);
            }
            if (batch !== batches[batches.length - 1] && performance.now() - started >= 6) {
                const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
                if (scheduler?.yield) await scheduler.yield();
                else await new Promise<void>(resolve => setTimeout(resolve, 0));
                started = performance.now();
            }
        }
        // 默认按相关性，分数相同保留卡册顺序。选定姓名排序时沿用已排好的输入顺序。
        if (!Fuse) return plain;
        if (!byName) hits.sort((a, b) => a.score - b.score);
        const rows = hits.map(({ item }) => originals.get(item) ?? item);
        // Fuse 7.1 单独给每张卡计分。只记住完整卡册最后一次普通搜索的结果引用，不保留索引。
        if (snapshot?.rows === items && filtered && active() && sameFuse(key)) {
            snapshot.last = { text, order: byName ? snapshot.order : null, rows, key };
        }
        return rows;
    };
    // 仅较重的连续键入需要等待。小卡册在同一事件循环内合并重复输入即可。
    return { run, key, large: batches.length > 1 || items.length > 100, delay: batches.length > 3 ? 55 : 0 };
}

function literal({ user }: Item, text: string) {
    return user.name.toLocaleLowerCase().includes(text) || user.title.toLocaleLowerCase().includes(text) ||
        user.body.toLocaleLowerCase().includes(text) || user.tags?.some(tag => tag.toLocaleLowerCase().includes(text)) ||
        user.notes?.toLocaleLowerCase().includes(text) || false;
}

export function tagMatches(selection: string[] | null) {
    if (selection === null) return (item: Item) => !item.user.tags?.length;
    const keys = new Set(selection.map(tagKey));
    return ({ user }: Item) => {
        if (!keys.size) return true;
        if (!user.tags || user.tags.length < keys.size) return false;
        // 标签在读取时已按相同规则去重。无需为每张人设再分配一份集合。
        let remaining = keys.size;
        for (const name of user.tags) if (keys.has(tagKey(name)) && --remaining === 0) return true;
        return false;
    };
}

function chooseTags(s: Library, filter: boolean, after: () => void) {
    const target = s.form;
    void import('./tags.js').then(({ editTags }) => {
        if (!s.loading && s.form === target) editTags(s, filter, after);
    }).catch(() => s.note(s.tr('failed'), true));
}

// 翻页时按钮可能被替换或变灰。到达边界后把焦点交给反方向按钮。
function focusPager(direction: 'prev' | 'next', prev: HTMLButtonElement, next: HTMLButtonElement) {
    const target = direction === 'prev' ? prev : next;
    const other = direction === 'prev' ? next : prev;
    (target.disabled ? other : target).focus({ preventScroll: true });
}

// 酒馆刷新后会给出新数组。仅复用上一次完整排序，筛选时仍读取最新的收藏和标签。
type Album = {
    order: Library['order']; rows: Item[];
    last?: { text: string; order: Library['order'] | null; rows: Item[]; key: unknown[] };
};
const nameOrder = new WeakMap<Item[], Album>();
function orderedRows(items: Item[], order: Library['order'], include?: (item: Item) => boolean) {
    const cached = nameOrder.get(items);
    if (cached?.order === order) return include ? cached.rows.filter(include) : cached.rows;
    // 切换方向时沿用上一次排好的行。稳定排序保留同名项的原始先后。
    const source = cached?.rows ?? items;
    const rows = include ? source.filter(include) : source.slice();
    const direction = order === 'asc' ? 1 : -1;
    rows.sort((a, b) => direction * compareNames(a.user.name, b.user.name));
    if (!include) nameOrder.set(items, { order, rows });
    return rows;
}

// 切语言、翻页或更换筛选条件保留手选排序，清空搜索后再恢复按相关性查找。
const nameSorted = new WeakSet<Library>();
export function drawList(s: Library, restore?: { top: number; count: number; pending?: string }, reveal = restore?.pending) {
    const aside = make('aside', 'pmx-library');
    aside.setAttribute('aria-label', s.tr('library'));
    const row = make('div', 'pmx-filter');
    const find = make('div', 'pmx-find');
    const search = make('input');
    search.type = 'search';
    search.autocomplete = 'off';
    search.placeholder = s.tr('search');
    search.title = s.tr('searchHelp');
    search.setAttribute('aria-label', s.tr('search'));
    search.value = s.filter;
    find.append(icon('search'), search);
    const fav = button(s.tr(s.starred ? 'all' : 'favOnly'), () => {
        s.starred = !s.starred;
        s.page = 0;
        s.updateList(false, 'favorite');
    }, 'star', 'pmx-fav', true);
    fav.setAttribute('aria-pressed', String(s.starred));
    const view = button(s.tr(s.grid ? 'list' : 'grid'), () => {
        s.grid = !s.grid;
        remember({ grid: s.grid });
        group.className = 'pmx-items ' + (s.grid ? 'pmx-grid' : 'pmx-rows');
        view.title = s.tr(s.grid ? 'list' : 'grid');
        const context = api();
        covers?.disconnect();
        for (const [id, { root: card }] of visible) {
            card.querySelector('.pmx-cover img')?.replaceWith(coverImage(s, id, context, covers));
        }
        view.setAttribute('aria-label', view.title);
        view.replaceChildren(icon(s.grid ? 'list' : 'grid'));
    }, s.grid ? 'list' : 'grid', 'pmx-ghost', true);
    const filteredByTags = s.tagFilter === null || s.tagFilter.length > 0;
    const focusFilter = () => s.panel.querySelector<HTMLButtonElement>('.pmx-tag-filter')?.focus({ preventScroll: true });
    const tags = button(s.tr('filterTags'), () => chooseTags(s, true, focusFilter), 'tag', 'pmx-tag-filter', true);
    tags.setAttribute('aria-haspopup', 'dialog');
    tags.setAttribute('aria-pressed', String(filteredByTags));
    row.append(find, tags, fav, view);
    const group = make('div', 'pmx-items ' + (s.grid ? 'pmx-grid' : 'pmx-rows'));
    // 浏览器的默认懒加载会预读好几屏。完整卡面统一由可视区观察器按需触发，避免打开窗口首帧集中解码。
    const covers = typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries, self) => {
            for (const entry of entries) {
                const img = entry.target as HTMLImageElement;
                if (!entry.isIntersecting || !img.dataset.cover || !group.contains(img)) continue;
                self.unobserve(img);
                img.src = img.dataset.cover;
                delete img.dataset.cover;
            }
        }, { root: group, rootMargin: '240px 0px' }) : undefined;
    let lastTop = restore?.top ?? 0;
    group.onscroll = () => { if (group.clientHeight) lastTop = group.scrollTop; };
    let revealCard: HTMLElement | undefined;
    const restoreScroll = () => {
        if (!group.isConnected || !group.clientHeight) return;
        if (lastTop) group.scrollTop = lastTop;
        if (revealCard && revealCard === marked) {
            const box = group.getBoundingClientRect(), card = revealCard.getBoundingClientRect();
            if (card.top < box.top) group.scrollTop += card.top - box.top;
            else if (card.bottom > box.bottom) group.scrollTop += card.bottom - box.bottom;
        }
        revealCard = undefined;
    };
    const nav = make('div', 'pmx-pages pmx-line');
    const dir = button(s.tr(s.order === 'asc' ? 'descending' : 'ascending'), () => {
        const direction = s.order === 'asc' ? 'desc' : 'asc';
        try { setSort(direction); } catch { s.note(s.tr('missingNative'), true); }
        s.order = direction;
        if (s.filter.trim()) nameSorted.add(s);
        s.page = 0;
        s.updateList(false, 'sort');
    }, 'sort', 'pmx-ghost', true);
    const size = make('select');
    size.setAttribute('aria-label', s.tr('perPage'));
    for (const n of [5,10,25,50,100,250,500,1000]) size.append(new Option(String(n), String(n)));
    size.value = String(s.pageSize);
    const prev = button(s.tr('previousPage'), () => { s.page--; paint(); focusPager('prev', prev, next); }, 'prev', 'pmx-ghost', true);
    const pageNum = make('span', 'pmx-muted');
    const next = button(s.tr('nextPage'), () => { s.page++; paint(); focusPager('next', prev, next); }, 'next', 'pmx-ghost', true);
    nav.append(dir, size, make('span', 'pmx-fill'), prev, pageNum, next);
    const matchTags = filteredByTags ? tagMatches(s.tagFilter) : undefined;
    const include = s.starred || matchTags
        ? (item: Item) => (!s.starred || s.favorite.has(item.id)) && (!matchTags || matchTags(item))
        : undefined;
    let source: Item[] | undefined = s.items;
    const numbers = sameNameNumbers(source);
    let items: Item[] | undefined;
    let matching: ReturnType<typeof gallerySearch> | undefined;
    const visible = new Map<string, ReturnType<typeof tile>>();
    const updateActive = (previous: string) => {
        const ctx = api();
        visible.get(previous)?.updateActive(ctx);
        visible.get(s.active)?.updateActive(ctx);
    };
    const updateLocks = () => {
        const ctx = api();
        for (const card of visible.values()) card.updateLocks(ctx);
    };
    let results = source;
    // 保存后定位、翻页和分批追加都要判断所选卡是否仍在结果里。只记住这一张的位置。
    let located: string | undefined, position = -1;
    const locate = (id: string) => {
        if (located !== id) {
            position = results.findIndex(item => item.id === id);
            located = id;
        }
        return position;
    };
    let marked: HTMLElement | undefined;
    let timer = 0, revision = 0, frame = 0;
    let observer: IntersectionObserver | undefined;
    const stopReveal = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        revealCard = undefined;
    };

    const select = () => {
        const id = s.form.id;
        const current = id ? visible.get(id)?.root : undefined;
        if (marked !== current) {
            if (marked) {
                marked.classList.remove('is-selected');
                marked.querySelector('.pmx-tile-body')?.setAttribute('aria-pressed', 'false');
            }
            if (current) {
                current.classList.add('is-selected');
                current.querySelector('.pmx-tile-body')?.setAttribute('aria-pressed', 'true');
            }
            marked = current;
        }
        const filtered = Boolean(s.filter.trim() || s.starred || filteredByTags);
        s.panel.classList.toggle('pmx-filtered-out', !!id && filtered && !current && locate(id) < 0);
    };
    const paint = () => {
        stopReveal();
        const initial = restore;
        restore = undefined;
        observer?.disconnect();
        observer = undefined;
        covers?.disconnect();
        visible.clear();
        marked = undefined;
        const pages = Math.max(1, Math.ceil(results.length / s.pageSize));
        // 保存后按实际搜索结果定位。改名可能换页，移除所筛标签则只显示筛选外提示。
        const target = reveal && reveal === s.form.id ? locate(reveal) : -1;
        const saved = target >= 0 ? reveal : undefined;
        reveal = undefined;
        if (target >= 0) s.page = Math.floor(target / s.pageSize);
        s.page = Math.max(0, Math.min(s.page, pages - 1));
        const start = s.page * s.pageSize;
        const end = Math.min(start + s.pageSize, results.length);
        pageNum.textContent = (s.page + 1) + ' / ' + pages;
        prev.disabled = s.page === 0;
        next.disabled = s.page >= pages - 1;
        lastTop = initial?.top ?? 0;
        group.scrollTop = 0;
        group.replaceChildren();
        // 超大分页先画前一屏及缓冲区，靠近末尾再追加。没有观察器时直接画整页。
        const increment = end - start > 100 && typeof IntersectionObserver === 'function' ? 50 : s.pageSize;
        let cursor = start;
        const append = (count = increment) => {
            const before = cursor;
            const stop = Math.min(end, cursor + count);
            const context = api();
            const fragment = document.createDocumentFragment();
            for (; cursor < stop; cursor++) {
                const item = results[cursor]!;
                const card = tile(s, item, context, numbers.get(item.id), covers);
                visible.set(item.id, card);
                fragment.append(card.root);
            }
            group.append(fragment);
            select();
            if (saved && s.form.id === saved && before <= target) {
                // 每页可达千张。改名后跨越很多行时，逐帧补足到目标，随时允许改筛选或换卡。
                if (cursor <= target) {
                    frame = requestAnimationFrame(() => {
                        frame = 0;
                        if (s.form.id === saved) append();
                        else observer?.observe(group.lastElementChild!);
                    });
                    return;
                }
                revealCard = marked;
                queueMicrotask(restoreScroll);
            }
            if (cursor < end) observer?.observe(group.lastElementChild!);
        };
        if (increment < end - start) {
            observer = new IntersectionObserver((changes, self) => {
                if (self !== observer || !changes.some(e => e.isIntersecting && e.target === group.lastElementChild)) return;
                self.disconnect();
                append();
            }, { root: group, rootMargin: '540px 0px' });
        }
        append(Math.max(increment, initial?.count ?? 0));
        // 首次绘制可能发生在挂载前，或等搜索分批完成后。需要先补足原有行数再还原滚动。
        if (initial?.top && !revealCard) queueMicrotask(restoreScroll);
        if (start === end) {
            const empty = make('div', 'pmx-empty');
            empty.append(icon('user'), make('span', '', s.tr('empty')));
            if (s.filter || s.starred || filteredByTags) empty.append(button(s.tr('clear'), () => {
                s.filter = '';
                s.starred = false;
                s.tagFilter = [];
                s.page = 0;
                s.updateList();
            }));
            group.append(empty);
        }
    };
    const dispose = () => {
        stopReveal();
        ++revision;
        // 旧输入框可能迟到一个 compositionend。断开它和卡册的联系，同时释放本次搜索的索引。
        if (source && s.abort.signal.aborted) nameOrder.delete(source);
        source = matching = undefined;
        clearTimeout(timer);
        observer?.disconnect();
        covers?.disconnect();
        observer = undefined;
    };
    const query = (delay: boolean) => {
        if (!source) return;
        stopReveal();
        const token = ++revision;
        const valid = () => token === revision && !s.abort.signal.aborted;
        clearTimeout(timer);
        const text = s.filter.toLocaleLowerCase().trim();
        if (!text && nameSorted.delete(s)) matching = undefined;
        const finish = (rows: Item[]) => {
            results = rows;
            located = undefined;
            group.removeAttribute('aria-busy');
            group.inert = false;
            paint();
        };
        const byName = nameSorted.has(s);
        const snapshot = nameOrder.get(source);
        const previous = snapshot?.last;
        const sameRanking = previous?.order === null && snapshot?.order === s.order;
        if (previous && previous.text === text && (byName || sameRanking) && sameFuse(previous.key)) {
            if (byName && previous.order !== s.order) {
                // 按姓名重排时从卡册取出命中项，同名卡不能沿用相关性排序。最后才按当前收藏和标签缩小范围。
                const hits = new Set(previous.rows);
                previous.rows = orderedRows(source, s.order, item => hits.has(item));
                previous.order = s.order;
            }
            finish(include ? previous.rows.filter(include) : previous.rows);
            return;
        }
        if (snapshot) delete snapshot.last;
        if (!items) results = items = orderedRows(source, s.order, include);
        if (!text || !items.length) { finish(items); return; }
        observer?.disconnect();
        observer = undefined;
        prev.disabled = next.disabled = true;
        group.inert = true;
        group.setAttribute('aria-busy', 'true');
        if (matching && !sameFuse(matching.key)) matching = undefined;
        const engine = matching ??= gallerySearch(items, byName, nameOrder.get(source));
        const begin = () => {
            if (!valid()) return;
            void engine.run(text, valid).then(rows => {
                if (rows && valid()) finish(rows);
            }).catch(() => {
                if (valid()) { finish([]); s.note(s.tr('failed'), true); }
            });
        };
        if (delay && engine.large) timer = window.setTimeout(begin, engine.delay);
        else queueMicrotask(begin);
    };
    size.onchange = () => {
        restore = undefined;
        reveal = undefined;
        s.pageSize = Number(size.value);
        remember({ perPage: s.pageSize });
        s.page = 0;
        if (!group.inert) paint();
    };
    const input = (event: Event) => {
        if (!source || s.filter === search.value) return;
        restore = undefined;
        reveal = undefined;
        s.filter = search.value;
        s.page = 0;
        // 粘贴、输入法选词后的文本已经完整，不必再等一次键盘防抖。
        const type = (event as InputEvent).inputType;
        query(event.type !== 'compositionend' && type !== 'insertFromComposition' && type !== 'insertCompositionText' &&
            type !== 'insertFromPaste' && type !== 'insertFromDrop');
    };
    search.addEventListener('input', event => { if (!(event as InputEvent).isComposing) input(event); });
    search.addEventListener('compositionend', input);
    query(false);
    aside.append(row);
    aside.append(button(s.tr('resumeDraft'), () => s.resumeDraft(), 'edit', 'pmx-resume'));
    if (filteredByTags) {
        const line = make('div', 'pmx-line pmx-current-tags');
        const names = s.tagFilter?.join(' + ') ?? s.tr('noTags');
        const selected = button(names, () => chooseTags(s, true, focusFilter), s.tagFilter ? 'tag' : 'noTag', 'pmx-fill pmx-ghost');
        if (!s.tagFilter) selected.setAttribute('aria-label', s.tr('systemFilter') + ' · ' + names);
        const clear = button(s.tr('clearTags'), () => {
            s.tagFilter = [];
            s.page = 0;
            s.updateList();
            focusFilter();
        }, 'close', 'pmx-ghost', true);
        line.append(selected, clear);
        aside.append(line);
    }
    if (!s.form.id && s.form.art) {
        const preview = button(s.tr('artDraft'), () => s.showArtwork(null), undefined, 'pmx-draft-art', true);
        preview.classList.remove('pmx-icon');
        preview.append(picture(s.form.art.url), make('span', '', s.tr('artDraft')), icon('expand'));
        aside.append(preview);
    }
    aside.append(group, nav);
    // 窄屏详情会隐藏卡册。换语言重绘时，尚未滚到的目标也要随滚动位置交给新列表。
    const place = () => {
        const pending = reveal ?? (revealCard || frame ? s.form.id : undefined);
        if (group.inert && !pending) return restore;
        return {
            top: restore?.top ?? (group.clientHeight ? group.scrollTop : lastTop),
            count: restore?.count ?? visible.size,
            ...(pending && { pending }),
        };
    };
    return { root: aside, select, updateActive, updateLocks, dispose, place, restoreScroll, favorite: fav, sort: dir };
}

function sourceOptions(s: Library) {
    const f = s.form;
    const card = f.source!;
    const region = make('div', 'pmx-source');
    const row = make('div', 'pmx-line pmx-wrap');
    const badge = make('strong', 'pmx-badge', (card.fromManager ? s.tr('brand') : 'CC') + ' · ' + card.format);
    row.append(badge);
    const toggle = (key: 'swap' | 'withPersonality', cb: HTMLInputElement) => {
        if (key === 'swap' && f.swapLocked) { cb.checked = f.swap; return; }
        const next = cb.checked;
        const apply = () => {
            if (s.form !== f || (key === 'swap' && f.swapLocked)) return;
            try {
                f.user.body = selectText(card, key === 'withPersonality' ? next : f.withPersonality, key === 'swap' ? next : f.swap);
            } catch {
                cb.checked = !next;
                s.note(s.tr('tooMuchText'), true);
                return;
            }
            f[key] = next;
            f.extractedBody = f.user.body;
            s.dirty = true;
            s.updateEditor();
        };
        if (f.user.body !== f.extractedBody) {
            cb.checked = !next;
            s.confirm(s.tr('manual'), s.tr('extract'), apply);
        } else apply();
    };
    const canMerge = card.personality && !(f.swap && card.sameAfterSwap);
    if (canMerge) row.append(choice(s.tr('personality'), f.withPersonality, cb => toggle('withPersonality', cb)));
    row.append(choice(s.tr('swap'), f.swap, cb => toggle('swap', cb), f.swapLocked));
    region.append(row, make('p', 'pmx-muted', s.tr('automatic')));
    if (f.swapLocked) region.append(make('p', 'pmx-warning', s.tr('swapLocked')));
    if (card.personalitySkipped || (canMerge && !f.withPersonality && card.profile.body.trim() &&
        card.profile.body.length + card.personality.length + 2 > 256000)) {
        region.append(make('p', 'pmx-warning', s.tr('personalitySkipped')));
    }
    if (card.extrasLimited) region.append(make('p', 'pmx-warning', s.tr('extrasLimited')));
    if (card.legacyExtras) region.append(make('p', 'pmx-warning', s.tr('legacyExtras')));
    if (card.brokenBook) region.append(make('p', 'pmx-warning', s.tr('brokenBook')));
    return region;
}

function cardInfo(s: Library) {
    const f = s.form;
    const root = make('div', 'pmx-card-info');
    const row = make('div', 'pmx-line pmx-info-row');
    const labels = button(s.tr('editTags'), () => chooseTags(s, false, drawTags), 'tag', 'pmx-edit-tags pmx-ghost');
    labels.setAttribute('aria-haspopup', 'dialog');
    // 等待标签模块时切换语言会重建编辑器。应用时只更新仍在编辑这份草稿的按钮。
    function drawTags(target = s.panel.querySelector<HTMLButtonElement>('.pmx-edit-tags')) {
        if (!target || s.form !== f) return;
        const names = f.user.tags ?? [];
        const label = s.tr(names.length ? 'editTags' : 'addTags');
        target.setAttribute('aria-label', label);
        target.title = names.length ? label + ' · ' + names.join(' · ') : label;
        target.replaceChildren(icon('tag'));
        if (!names.length) target.append(make('span', '', label));
        else {
            for (const name of names.slice(0, 2)) target.append(make('span', 'pmx-tag-text', name));
            if (names.length > 2) target.append(make('small', '', '+' + (names.length - 2)));
        }
        target.append(icon('plus'));
    }
    drawTags(labels);
    // 注释只作文本笔记。默认折叠，打开时才创建编辑框，长内容不占用卡册的显示空间。
    const section = make('div', 'pmx-notes');
    section.id = 'pmx-creator-notes';
    const count = make('small');
    const toggle = button(s.tr('notes'), () => { f.notesOpen = !f.notesOpen; show(); }, 'note', 'pmx-note-toggle pmx-ghost');
    toggle.setAttribute('aria-controls', section.id);
    toggle.append(count, icon('caret'));
    function updateCount() {
        const n = characterCount(f.user.notes?.replace(/\r\n/g, '\n') ?? '');
        count.hidden = !n;
        count.textContent = s.tr('notesCount').replace('{{count}}', n.toLocaleString());
        toggle.title = s.tr('notes') + (n ? ' · ' + n + ' ' + s.tr(n === 1 ? 'oneChar' : 'charCount') : '');
    }
    function show() {
        toggle.setAttribute('aria-expanded', String(!!f.notesOpen));
        section.hidden = !f.notesOpen;
        if (!f.notesOpen || section.childElementCount) return;
        const notes = make('textarea');
        notes.id = 'pmx-notes-text';
        notes.rows = 4;
        notes.maxLength = notesLimit;
        notes.title = s.tr('textLimit');
        notes.setAttribute('aria-label', s.tr('notes'));
        notes.placeholder = s.tr('notesHint');
        notes.value = f.user.notes ?? '';
        const read = textReader(f.source?.profile.notes ?? f.base.user.notes);
        notes.oninput = () => {
            if (notes.value) f.user.notes = read(notes.value);
            else delete f.user.notes;
            updateCount();
            s.change();
        };
        section.append(notes, make('p', 'pmx-muted', s.tr('notesPrivate')));
    }
    updateCount();
    show();
    row.append(labels, toggle);
    root.append(row, section);
    return root;
}

function identity(s: Library) {
    const f = s.form;
    const row = make('div', 'pmx-ident');
    const art = f.art || artwork(f.id);
    const photo = button(s.tr('change'), () => s.pickPhoto(), undefined, 'pmx-photo', true);
    photo.classList.remove('pmx-icon');
    const face = make('div', 'pmx-face');
    face.append(icon('user'));
    if (f.preview) face.append(picture(f.preview, true));
    else if (f.id) {
        const native = portrait(f.id);
        const thumb = portrait(f.id, true, api());
        const links = thumb !== native ? [thumb, native] : [native];
        const image = picture(links[0]!, true);
        let position = 0;
        image.onerror = () => {
            const next = links[++position];
            if (next) image.src = next;
            else image.hidden = true;
        };
        face.append(image);
    }
    const caption = make('span', '', s.tr('change'));
    caption.prepend(icon('photo'));
    photo.append(face, caption);
    const stack = make('div', 'pmx-stack');
    const name = make('input');
    name.type = 'text';
    name.maxLength = 160;
    name.autocomplete = 'off';
    name.value = f.user.name;
    name.placeholder = s.tr('name');
    name.required = true;
    const title = make('input');
    title.type = 'text';
    title.maxLength = 300;
    title.autocomplete = 'off';
    title.value = f.user.title;
    title.placeholder = s.tr('optional');
    const warning = make('p', 'pmx-warning');
    warning.id = 'pmx-name-warning';
    const checkName = () => {
        // 单行输入框会隐藏导入姓名中的换行，校验使用的仍是草稿里的原文。
        const hidden = /[\x00-\x1f]/.test(f.user.name);
        warning.hidden = !hidden && (!!f.id || !hasSameName(s.items, name.value));
        warning.textContent = s.tr(hidden ? 'hiddenName' : 'duplicateName');
        if (hidden) name.setAttribute('aria-invalid', 'true');
        else name.removeAttribute('aria-invalid');
        if (warning.hidden) name.removeAttribute('aria-describedby');
        else name.setAttribute('aria-describedby', warning.id);
    };
    checkName();
    name.oninput = () => { f.user.name = name.value; checkName(); s.change(); };
    title.oninput = () => { f.user.title = title.value; s.change(); };
    const top = make('div', 'pmx-line pmx-name-row');
    top.append(field(s.tr('name'), name, 'pmx-fill'));
    if (f.id) {
        const id = f.id;
        const more = button(s.tr('actions'), () => actions(s, id), 'menu', 'pmx-more-actions', true);
        top.append(more);
    }
    stack.append(top, field(s.tr('title'), title), warning);
    if (art || f.id) {
        const artTools = make('div', 'pmx-line pmx-art-tools');
        artTools.append(button(s.tr('viewArt'), () => s.showArtwork(f.id), 'expand', 'pmx-ghost'));
        if (art) artTools.append(button(s.tr('reframe'), () => void s.openPhoto(), 'crop', 'pmx-ghost'));
        stack.append(artTools);
    }
    row.append(photo, stack);
    return row;
}

// 预览换语言或头像时保留条目位置。草稿释放后不再持有对应的世界书。
const reviewPositions = new WeakMap<Book, { cursor: number; open: boolean }>();
function preview(s: Library) {
    const f = s.form;
    const book = f.book!;
    const position = reviewPositions.get(book) ?? { cursor: 0, open: false };
    reviewPositions.set(book, position);
    const details = make('details', 'pmx-review');
    const summary = make('summary', '', s.tr('seeEntries'));
    details.append(summary);
    const content = make('div', 'pmx-stack');
    details.append(content);
    const format = f.swap && f.source?.book === book ? turn : (text: string) => text;
    const paint = (direction?: 'prev' | 'next') => {
        const e = book.entries[position.cursor];
        if (!e) { content.replaceChildren(make('span', '', s.tr('emptyBook'))); return; }
        const controls = make('div', 'pmx-line');
        const prev = button(s.tr('prev'), () => { --position.cursor; paint('prev'); }, 'prev', '', true);
        const next = button(s.tr('next'), () => { ++position.cursor; paint('next'); }, 'next', '', true);
        prev.disabled = position.cursor === 0;
        next.disabled = position.cursor >= book.entries.length - 1;
        const title = make('strong', 'pmx-fill', [e.name, e.name === e.comment ? '' : e.comment].filter(Boolean).join(' · ') || s.tr('untitled'));
        controls.append(title, prev, make('span', '', (position.cursor + 1) + ' / ' + book.entries.length), next);
        const flags = [e.enabled ? '' : s.tr('disabled'), e.constant ? s.tr('constant') : '', ...e.keys.map(format)];
        if (e.secondary_keys.length) flags.push(s.tr('secondaryKeys') + ' · ' + e.secondary_keys.map(format).join(' / '));
        if (e.priority !== undefined) flags.push(s.tr('priority') + ' ' + e.priority);
        const keys = make('p', 'pmx-muted', flags.filter(Boolean).join(' · '));
        content.replaceChildren(controls, keys, make('pre', 'pmx-read', format(e.content)));
        if (book.description) content.prepend(make('p', 'pmx-muted pmx-read', s.tr('bookDescription') + ' · ' + book.description));
        if (direction) focusPager(direction, prev, next);
    };
    details.open = position.open;
    if (position.open) paint();
    details.ontoggle = () => {
        position.open = details.open;
        if (details.open && !content.childElementCount) paint();
    };
    return details;
}

// 酒馆每次提供一份新的书名数组。内容未变时移动已有选框，保留整套 option。
const bookMenus = new WeakMap<Library, {
    names: string[]; missing: string; language: string; select: HTMLSelectElement;
}>();
function bookMenu(s: Library, names: string[]) {
    const menu = bookMenus.get(s);
    const world = s.form.world;
    const missing = world && !names.includes(world) ? world : '';
    if (menu && menu.language === s.language && menu.missing === missing && menu.names.length === names.length &&
        names.every((name, i) => name === menu.names[i])) return menu.select;
    const select = make('select');
    select.append(new Option(s.tr('chooseBook'), ''));
    if (missing) select.append(new Option(missing + ' · ' + s.tr('missingBook'), missing));
    for (const name of names) select.append(new Option(name, name));
    bookMenus.set(s, { names, missing, language: s.language, select });
    return select;
}

// 导入预览只读，切换语言、头像或视角时不需要重新遍历整本书。
const macroChecks = new WeakMap<Book, boolean>();
function hasBookMacros(book: Book) {
    let found = macroChecks.get(book);
    if (found == null) {
        found = book.entries.some(e => hasOtherMacros(e.content) || e.keys.some(hasOtherMacros) || e.secondary_keys.some(hasOtherMacros));
        macroChecks.set(book, found);
    }
    return found;
}

function bookField(s: Library) {
    const f = s.form;
    const wrap = make('div', 'pmx-book pmx-stack');
    const row = make('div', 'pmx-line');
    const names = worlds();
    const select = bookMenu(s, names);
    select.value = f.world;
    select.disabled = f.embed;
    select.onchange = () => { f.world = select.value; s.change(); };
    const picker = button(s.tr('localBook'), () => s.pick('.json,application/json', file => s.openBook(file)), 'upload', 'pmx-json');
    row.append(field(s.tr('book'), select, 'pmx-fill'));
    const controls = make('div', 'pmx-line');
    controls.append(picker);
    row.append(controls);
    let open: HTMLButtonElement | undefined;
    let original = '';
    const updateOpen = () => { if (open) open.hidden = f.embed || original !== select.value; };
    const updateActive = () => {
        original = f.id && f.id === s.active ? s.items.find(item => item.id === f.id)?.world ?? '' : '';
        if (original && f.id) {
            if (!open) {
                open = bookButton(s, f.id, original);
                controls.prepend(open);
            }
            updateOpen();
        } else if (open) {
            if (document.activeElement === open) picker.focus({ preventScroll: true });
            open.remove();
            open = undefined;
        }
    };
    updateActive();
    wrap.addEventListener('change', updateOpen);
    wrap.append(row);
    if (f.book) {
        const note = make('section', 'pmx-incoming pmx-stack');
        const info = make('div', 'pmx-line pmx-wrap');
        const nested = f.book === f.source?.book;
        const label = make('strong', 'pmx-fill', s.suggestedName(names));
        label.prepend(icon('book'));
        const count = f.book.entries.length;
        const stats = make('span', 'pmx-muted', s.tr(nested ? 'included' : 'external') + ' · ' + count + ' ' + s.tr(count === 1 ? 'entry' : 'entries'));
        info.append(label, stats);
        const apply = choice(s.tr('bookImport'), f.embed, input => {
            f.embed = select.disabled = input.checked;
            s.change();
        });
        const actions = make('div', 'pmx-line pmx-wrap');
        actions.append(apply, preview(s));
        note.append(info, actions);
        if (hasBookMacros(f.book)) {
            note.append(make('p', 'pmx-warning', s.tr('checkBook')));
        }
        if (f.book.entries.some(e => e.extensions.vectorized === true)) note.append(make('p', 'pmx-warning', s.tr('vectors')));
        wrap.append(note);
    }
    return { root: wrap, updateActive };
}

function advanced(s: Library) {
    const person = s.form.user;
    const wrap = make('details', 'pmx-advanced');
    const row = make('div', 'pmx-line');
    const pos = make('select');
    for (const n of [0, 2, 3, 4, 9]) pos.append(new Option(s.tr(('p' + n) as Label), String(n)));
    if (person.position === 1 || s.form.base.user.position === 1 || s.form.source?.profile.position === 1) {
        pos.append(new Option(s.tr('p1'), '1'));
    }
    pos.value = String(person.position);
    const depth = make('input');
    depth.type = 'number';
    depth.min = '0';
    depth.max = '9999';
    depth.value = String(person.depth);
    const role = make('select');
    for (const [i, key] of (['system', 'user', 'assistant'] as const).entries()) role.append(new Option(s.tr(key), String(i)));
    const validRole = () => [0, 1, 2].includes(person.role);
    if (!validRole()) {
        const raw = new Option(String(person.role), String(person.role));
        raw.disabled = true;
        role.append(raw);
    }
    role.value = String(person.role);
    const warning = make('p', 'pmx-warning', s.tr('invalidPlacement'));
    const validate = () => {
        const validDepth = Number.isInteger(person.depth) && person.depth >= 0 && person.depth <= 9999;
        depth.setAttribute('aria-invalid', String(!validDepth));
        role.setAttribute('aria-invalid', String(!validRole()));
        warning.hidden = validDepth && validRole();
    };
    validate();
    const box = make('div', 'pmx-line pmx-depth');
    box.append(field(s.tr('depth'), depth), field(s.tr('role'), role));
    box.hidden = person.position !== 4;
    pos.onchange = () => { person.position = Number(pos.value); box.hidden = person.position !== 4; s.change(); };
    role.onchange = () => { person.role = Number(role.value); validate(); s.change(); };
    depth.oninput = () => {
        person.depth = Math.min(9999, Math.max(0, Math.floor(Number(depth.value))));
        validate();
        s.change();
    };
    depth.onchange = () => { depth.value = String(person.depth); };
    row.append(field(s.tr('pos'), pos, 'pmx-fill'), box);
    wrap.append(make('summary', '', s.tr('advanced')), row, warning);
    return wrap;
}

export function drawEditor(s: Library) {
    const f = s.form;
    const edit = make('section', 'pmx-editor');
    edit.setAttribute('aria-label', s.tr('profile'));
    s.panel.classList.toggle('pmx-dirty', s.dirty);
    const scroll = make('div', 'pmx-scroll');
    const area = make('textarea');
    area.rows = 5;
    area.maxLength = 256000;
    area.placeholder = s.tr('placeholder');
    area.value = f.user.body;
    const other = make('p', 'pmx-warning', s.tr('openMacro'));
    other.hidden = !hasOtherMacros(area.value);
    const read = textReader(f.extractedBody ?? f.base.user.body);
    area.oninput = () => {
        f.user.body = read(area.value);
        other.hidden = !hasOtherMacros(f.user.body);
        s.change();
    };
    const outside = make('p', 'pmx-muted pmx-filter-note', s.tr('outsideFilter'));
    outside.setAttribute('role', 'status');
    scroll.append(outside, identity(s));
    if (f.id) {
        const ctx = api();
        if (isRestoreConflict(ctx, f.id)) {
            const notice = make('div', 'pmx-line pmx-wrap');
            notice.append(make('p', 'pmx-warning pmx-fill', s.tr('restoreConflict')),
                button(s.tr('reviewRestore'), () => s.reviewRestored(), 'note'));
            scroll.append(notice);
        }
        if (hasPendingExtras(ctx, f.id)) {
            const notice = make('div', 'pmx-line pmx-wrap');
            notice.append(make('p', 'pmx-warning pmx-fill', s.tr('unlinkedExtras')),
                button(s.tr('reviewExtras'), () => reviewExtras(s), 'note'));
            scroll.append(notice);
        }
    }
    scroll.append(cardInfo(s));
    if (f.source) scroll.append(sourceOptions(s));
    const text = make('div', 'pmx-field pmx-body');
    const textRow = make('div', 'pmx-line pmx-description-head');
    const label = make('label', 'pmx-fill', s.tr('body'));
    area.id = 'pmx-description';
    label.htmlFor = area.id;
    textRow.append(label, editorTools(s, area));
    text.append(textRow, area);
    const book = bookField(s);
    scroll.append(text, other, book.root, advanced(s));
    if (f.source || f.book) scroll.append(make('p', 'pmx-muted', s.tr('caution')));
    const bar = make('footer', 'pmx-foot');
    if (f.book) {
        const jump = button(s.tr('book') + ' · ' + f.book.entries.length, () => {
            scroll.querySelector('.pmx-incoming')?.scrollIntoView({ block: 'center' });
            scroll.querySelector<HTMLDetailsElement>('.pmx-review')!.open = true;
        }, 'book', 'pmx-jump pmx-ghost');
        bar.append(jump);
    }
    if (f.id) {
        const out = button(s.tr('copyCard'), () => s.export(), 'download', 'pmx-out pmx-ghost');
        out.disabled = s.dirty;
        out.dataset.export = '';
        if (s.dirty) out.title = s.tr('saveFirst');
        bar.append(out);
    }
    const save = button(s.tr(f.id ? 'save' : 'add'), () => s.save(false));
    save.dataset.save = '';
    save.disabled = !!f.id && !s.dirty;
    const status = make('span', 'pmx-flex');
    bar.append(status, save);
    const updateFooter = () => {
        const active = !!f.id && f.id === s.active;
        save.classList.toggle('pmx-primary', active);
        const previous = bar.querySelector('[data-use]');
        if (active) {
            status.replaceChildren(make('span', 'pmx-active', s.tr('active')));
            if (previous && document.activeElement === previous) (save.disabled ? s.modal : save).focus({ preventScroll: true });
            previous?.remove();
            return;
        }
        status.replaceChildren();
        if (previous) return;
        const use = button(s.tr(!f.id || s.dirty ? 'saveUse' : 'use'), () => {
            if (!f.id || s.dirty) s.save(true);
            else s.switchTo(f.base); // 核对当前详情里看到的版本，列表可能已经刷新。
        }, 'swap', 'pmx-primary');
        use.dataset.use = '';
        bar.append(use);
    };
    updateFooter();
    edit.append(scroll, bar);
    return { root: edit, updateActive: () => { book.updateActive(); updateFooter(); } };
}
