import { button, icon, make } from './dom.js';
import { api, type Item } from './host.js';
import type { Library } from './library.js';
import { cardExtras, tagKey, tagLimit, tagsLimit } from './profile.js';

type Entry = { name: string; key: string; count: number };
type LocalTags = { tagMap?: Record<string, unknown>; tags?: { id?: unknown; name?: unknown }[] };

// 酒馆的角色分类还可能包含私人文件夹。只在从角色列表提取后给出候选，绝不按姓名猜来源。
export function localTags(file: string | undefined, source: LocalTags): string[] {
    if (!file || !source.tagMap || !Object.hasOwn(source.tagMap, file) || !Array.isArray(source.tags)) return [];
    const ids = source.tagMap[file];
    if (!Array.isArray(ids) || !ids.length) return [];
    const wanted = new Set<unknown>(ids.filter(id => typeof id === 'string' || typeof id === 'number'));
    const names = source.tags.filter(t => t && wanted.has(t.id)).map(t => t.name);
    return cardExtras(null, names).tags ?? [];
}

// 只在打开选择器时统计，卡册常驻时不保留第二套标签索引。
export function catalog(items: Item[]) {
    const byKey = new Map<string, Entry>();
    let untagged = 0;
    for (const { user } of items) {
        if (!user.tags?.length) untagged++;
        for (const name of user.tags ?? []) {
            const key = tagKey(name);
            const entry = byKey.get(key);
            if (entry) entry.count++;
            else byKey.set(key, { name, key, count: 1 });
        }
    }
    const compare = new Intl.Collator(undefined, { numeric: true }).compare;
    const sorted = Array.from(byKey.values()).sort((a, b) => b.count - a.count || compare(a.name, b.name));
    return { sorted, untagged };
}

export function editTags(s: Library, filter: boolean, after: () => void) {
    if (s.abort.signal.aborted || !s.modal.open || s.modal.querySelector('dialog[open]')) return;
    const f = s.form;
    const pop = s.popup(s.tr(filter ? 'filterTags' : 'editTags'), 'pmx-tag-dialog');
    const { sorted, untagged } = catalog(s.items);
    const initial = filter ? s.tagFilter : f.user.tags ?? [];
    let onlyEmpty = initial === null;
    const selected = new Map((initial ?? []).map(name => [tagKey(name), name]));
    const choices = new Map(sorted.map(row => [row.key, row]));
    const local = new Map<string, Entry>();
    if (!filter) {
        for (const name of localTags(f.fromAvatar, api() as LocalTags)) {
            const key = tagKey(name);
            if (!choices.has(key)) local.set(key, { name, key, count: 0 });
        }
        // 从卡片读来的标签即使还没保存，移除后也可以点回来。
        for (const [key, name] of selected) {
            if (!choices.has(key) && !local.has(key)) choices.set(key, { name, key, count: 0 });
        }
    }
    const row = make('div', 'pmx-line');
    const input = make('input');
    input.type = 'search';
    input.autocomplete = 'off';
    input.maxLength = (2 * tagLimit + 2) * tagsLimit;
    input.placeholder = s.tr(filter ? 'findTags' : 'tagInput');
    input.setAttribute('aria-label', input.placeholder);
    row.append(input);
    const alert = make('p', 'pmx-warning', s.tr('invalidTags'));
    alert.setAttribute('role', 'alert');
    alert.hidden = true;
    const chosen = make('div', 'pmx-tag-tray');
    chosen.setAttribute('role', 'group');
    chosen.setAttribute('aria-label', s.tr('selectedTags'));
    const options = make('div', 'pmx-tag-options');
    const actions = make('div', 'pmx-line pmx-end');
    const count = make('span', 'pmx-muted pmx-fill');
    const add = button(s.tr('addTag'), () => { if (addTyped()) input.focus(); }, 'plus');
    if (!filter) row.append(add);
    let visible = 48;
    const optionsPresent = filter || !!local.size || !!choices.size;
    const noTags = s.tr('noTags');
    const system = s.tr('systemFilter') + ' · ' + noTags;
    if (optionsPresent) options.classList.add('pmx-has-options');

    const toggle = (entry: Entry | null) => {
        alert.hidden = true;
        if (entry === null) {
            selected.clear();
            onlyEmpty = !onlyEmpty;
        } else if (!selected.delete(entry.key)) {
            if (selected.size >= tagsLimit) { alert.hidden = false; return; }
            onlyEmpty = false;
            selected.set(entry.key, entry.name);
        }
        if (!filter) input.value = '';
        renderSelection();
        render(entry?.key ?? null);
    };

    // 键入和翻页只改变候选项，避免每次都重建最多 128 枚已选标签和事件处理器。
    const renderSelection = () => {
        count.textContent = filter ? s.tr('tagAnd') : selected.size + ' / ' + tagsLimit;
        chosen.replaceChildren();
        const remove = (name: string, entry: Entry | null) => {
            const chip = button(name, () => toggle(entry), entry ? undefined : 'noTag', 'pmx-tag-pill pmx-tag-chosen');
            chip.setAttribute('aria-label', s.tr('removeTag') + ' · ' + (entry ? name : system));
            chip.append(icon('close'));
            chosen.append(chip);
        };
        if (onlyEmpty) remove(noTags, null);
        for (const [key, name] of selected) remove(name, { key, name, count: 0 });
        chosen.hidden = !chosen.childElementCount;
    };

    let lastInput = '';
    const render = (refocus?: string | null) => {
        let nextFocus: HTMLButtonElement | undefined;
        lastInput = input.value;
        const term = tagKey(lastInput);
        add.disabled = !term;
        const top = options.scrollTop;
        options.replaceChildren();
        let seen = 0;
        if (filter && (tagKey(noTags).includes(term) || tagKey(s.tr('noTagsAlias')).includes(term))) {
            const b = button(noTags, () => toggle(null), 'noTag', 'pmx-tag-pill');
            b.setAttribute('aria-label', system);
            b.setAttribute('aria-pressed', String(onlyEmpty));
            b.append(make('small', '', String(untagged)));
            const tray = make('div', 'pmx-tag-tray');
            tray.append(b);
            options.append(make('div', 'pmx-tag-heading', s.tr('systemFilter')), tray);
            if (refocus === null) nextFocus = b;
        }
        const section = (entries: Map<string, Entry>, title: 'knownTags' | 'localTags') => {
            const box = make('div', 'pmx-tag-tray');
            for (const entry of entries.values()) {
                if (!entry.key.includes(term)) continue;
                if (++seen > visible) break;
                const b = button(entry.name, () => toggle(entry), undefined, 'pmx-tag-pill');
                b.setAttribute('aria-pressed', String(selected.has(entry.key)));
                if (entry.count) b.append(make('small', '', String(entry.count)));
                if (refocus === entry.key) nextFocus = b;
                box.append(b);
            }
            if (box.childElementCount) options.append(make('div', 'pmx-tag-heading', s.tr(title)), box);
        };
        if (local.size) section(local, 'localTags');
        section(choices, 'knownTags');
        if (!options.childElementCount && optionsPresent) {
            options.append(make('p', 'pmx-muted', s.tr(filter ? 'noMatchTags' : 'newTagHint')));
        }
        if (seen > visible) {
            options.append(button(s.tr('moreTags'), () => { visible += 48; render(); }, 'caret', 'pmx-ghost'));
        }
        options.hidden = !options.childElementCount;
        options.scrollTop = top;
        if (refocus !== undefined) (nextFocus ?? input).focus({ preventScroll: true });
    };

    // 输入框同时用于搜索和新增。粘贴多项时整批校验，出错就保留输入，方便修正。
    function addTyped() {
        if (!input.value.trim()) return true;
        const parsed = cardExtras(null, input.value);
        const incoming = parsed.tags ?? [];
        const additions = incoming.filter(name => !selected.has(tagKey(name)));
        if (parsed.limited || !incoming.length || selected.size + additions.length > tagsLimit) {
            alert.hidden = false;
            return false;
        }
        for (const name of additions) {
            const key = tagKey(name);
            const known = choices.get(key) ?? local.get(key);
            selected.set(key, known?.name ?? name);
            if (!known) choices.set(key, { key, name, count: 0 });
        }
        input.value = '';
        alert.hidden = true;
        visible = 48;
        renderSelection();
        render();
        return true;
    }

    const apply = () => {
        if (!filter && !addTyped()) return;
        const names = Array.from(selected.values());
        pop.close();
        if (filter) {
            s.tagFilter = onlyEmpty ? null : names;
            s.page = 0;
            s.updateList();
        } else if (s.form === f && (names.length !== initial?.length || names.some((name, i) => name !== initial[i]))) {
            if (names.length) f.user.tags = names;
            else delete f.user.tags;
            s.change();
        }
        after();
    };
    input.onkeydown = e => {
        if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (!filter) { addTyped(); return; }
        const term = tagKey(input.value);
        if (!term) apply();
        else if (choices.has(term)) {
            input.value = '';
            toggle(choices.get(term)!);
            input.focus();
        }
    };
    const refresh = () => {
        if (input.value === lastInput) return;
        visible = 48;
        alert.hidden = true;
        options.scrollTop = 0;
        render();
    };
    input.oninput = e => { if (!(e as InputEvent).isComposing) refresh(); };
    input.addEventListener('compositionend', refresh);
    actions.append(count, button(s.tr('cancel'), () => pop.close()), button(s.tr('apply'), apply, 'check', 'pmx-primary'));
    pop.append(row, alert, chosen, options, actions);
    renderSelection();
    render();
    pop.showModal();
    input.focus();
}
