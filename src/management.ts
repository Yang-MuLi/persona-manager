import { button, icon, make, type Glyph } from './dom.js';
import { api, current, linkedPreferences, links, type Lock } from './host.js';
import { chatLoading, connectionConflicts, hasPendingExtras, matchesSelection, pendingExtras, recoverExtras, selectionPending, stillSameChat } from './connections.js';
import { artThumbUrl, artwork, artUrl } from './art.js';
import type { Label } from './labels.js';
import type { Library } from './library.js';
import { cardExtras, characterCount } from './profile.js';

// 这些操作保留酒馆自己的对话框、当前聊天判断与数据格式。选择器均为固定常量。
const targets = {
    stats: '#PersonaManagement .user_stats_button',
    restore: '#personas_restore',
    originalHelp: '#PersonaManagement h3 a',
};
const switches = {
    notices: 'persona_show_notifications',
    multi: 'persona_allow_multi_connections',
    autoLock: 'persona_auto_lock',
};

function nativeButton(s: Library, key: keyof typeof targets, glyph: Glyph, pop?: HTMLDialogElement) {
    const el = document.querySelector<HTMLElement>(targets[key]);
    const action = button(s.tr(key), () => {
        if (!el) return;
        if (key === 'originalHelp') { el.click(); return; }
        pop?.close();
        s.leave(() => el.click());
    }, glyph);
    if (!el) { action.disabled = true; action.title = s.tr('missingNative'); }
    return action;
}

function syncButton(s: Library, id: string, pop: HTMLDialogElement) {
    const ctx = api(), sameChat = stillSameChat(ctx), name = ctx.name1 ?? '';
    const command = name && ctx.SlashCommandParser?.commands?.['persona-sync'];
    const native = document.querySelector<HTMLElement>('#sync_name_button');
    const ready = () => {
        const live = api();
        return !selectionPending() && sameChat() && s.form.id === id && (live.name1 ?? '') === name &&
            matchesSelection(id, live.powerUserSettings);
    };
    const apply = () => void s.task(async () => {
        const active = await current();
        if (s.abort.signal.aborted || !s.modal.open) return;
        if (chatLoading()) throw new Error('syncPending');
        if (active !== id || !ready()) {
            s.active = active;
            s.draw(true);
            throw new Error('staleAction');
        }
        // 1.20.1 在第一次 await 前就改写消息。确认放在上层，核对完立即交接原生命令。
        if (command) await command.callback({ quiet: 'true' }, '');
        s.modal.close();
        if (!command) native?.click(); // 旧宿主由原生按钮自行确认。
    });
    const action = button(s.tr('sync'), () => {
        pop.close();
        if (chatLoading()) { s.note(s.tr('syncPending'), true); return; }
        s.guard(() => {
            if (!ready()) { s.note(s.tr('staleAction'), true); return; }
            // 姓名可能相同，也可能含有替换符或宏。一次替换两个占位符，不再解释插入的文字。
            if (command) s.confirm(s.tr('syncConfirm').replace(/{{(name|avatar)}}/g,
                (_, key) => key === 'name' ? name : id), s.tr('sync'), apply);
            else apply();
        });
    }, 'swap');
    if (!command && !native) { action.disabled = true; action.title = s.tr('missingNative'); }
    return action;
}

// 只有主动打开核对框才预览旧资料，卡册搜索、普通导出、ZIP 都不读取这里的内容。
export function reviewExtras(s: Library) {
    const { id, base } = s.form;
    const ctx = api();
    const prefs = id && linkedPreferences(id, ctx);
    const rows = pendingExtras(ctx);
    if (!rows.length) { s.note(s.tr('staleAction'), true); return; }
    const pop = s.popup(s.tr('reviewExtras'), 'pmx-tools');
    const select = make('select');
    select.setAttribute('aria-label', s.tr('reviewExtras'));
    for (const [i, row] of rows.entries()) select.append(new Option('#' + (i + 1) + ' · ' + row.id, String(i)));
    select.value = String(Math.max(0, rows.findIndex(row => row.id === id)));
    const preview = make('div', 'pmx-stack pmx-review');
    const show = () => {
        const row = rows[Number(select.value)];
        preview.replaceChildren();
        if (!row) return;
        const { cardInfo, illustration, favorite } = row.entry;
        const info = cardExtras(cardInfo?.notes, cardInfo?.tags);
        const art = illustration && artwork(row.id, { [row.id]: illustration });
        if (row.entry.restoreConflict) preview.append(make('p', 'pmx-warning', s.tr('restoreConflict')));
        if (favorite) preview.append(make('span', 'pmx-muted', s.tr('wasFavorite')));
        if (info.notes) preview.append(make('p', 'pmx-read', info.notes));
        if (info.tags) preview.append(make('p', 'pmx-read', info.tags.join(' · ')));
        if (info.limited || (illustration && !art)) preview.append(make('p', 'pmx-warning', s.tr('invalidProfile')));
        if (art) {
            const image = make('img'), scale = Math.min(1, 168 / Math.max(art.width, art.height));
            const links = [artThumbUrl(art), artUrl(art, true)].filter((url, index, list): url is string => !!url && list.indexOf(url) === index);
            image.width = Math.max(1, Math.round(art.width * scale));
            image.height = Math.max(1, Math.round(art.height * scale));
            image.alt = s.tr('viewArt');
            image.decoding = 'async';
            let position = 0;
            image.onerror = () => {
                const next = links[++position];
                if (next) image.src = next;
                else image.replaceWith(make('p', 'pmx-warning', s.tr('artMissing')));
            };
            image.src = links[0]!;
            preview.append(image);
        }
    };
    const stack = make('div', 'pmx-stack');
    stack.append(make('p', 'pmx-warning', s.tr('extrasHint')), select, preview);
    pop.append(stack);
    select.onchange = show;
    show();
    if (!id || !prefs) pop.append(make('p', 'pmx-warning', s.tr('extrasNeedPersona')));
    else if (s.dirty) pop.append(make('p', 'pmx-warning', s.tr('saveFirst')));
    else if (Object.hasOwn(prefs.cardInfo ?? {}, id) || Object.hasOwn(prefs.illustrations ?? {}, id)) {
        pop.append(make('p', 'pmx-warning', s.tr('extrasOccupied')));
    } else if (!Object.hasOwn(ctx.powerUserSettings.persona_descriptions, id)) {
        pop.append(make('p', 'pmx-warning', s.tr('extrasPending')));
    } else {
        const target = base.user.name + ' · ' + id;
        pop.append(make('h4', 'pmx-person-heading', target), button(s.tr('attachExtras'), () => {
            const row = rows[Number(select.value)];
            if (!row) return;
            pop.close();
            s.confirm(s.tr('confirmExtras').replace('{{name}}', () => target), s.tr('attachExtras'), () => void s.task(async () => {
                if (s.dirty || s.form.id !== id || !s.fresh(base)) return;
                recoverExtras(api(), row.id, row.entry, id);
                s.refreshSaved();
                s.note(s.tr('extrasRecovered'));
            }));
        }, 'check', 'pmx-primary'));
    }
    pop.showModal();
}

export function tools(s: Library) {
    const pop = s.popup(s.tr('tools'), 'pmx-tools');
    const group = make('div', 'pmx-toolgrid');
    const fromList = button(s.tr('fromLibrary'), () => {
        pop.close();
        void s.openDirectory();
    }, 'mark');
    const classic = button(s.tr('native'), () => { pop.close(); s.leave(s.nativePanel); }, 'mark');
    const fromImage = button(s.tr('newPhoto'), () => { pop.close(); s.pickPhoto(true); }, 'photo');
    const backup = button(s.tr('backup'), () => {
        pop.close();
        void s.task(async () => (await import('./backup.js')).downloadBackup(s));
    }, 'download');
    backup.title = s.tr('backupTitle');
    group.append(fromList, fromImage, backup, nativeButton(s, 'restore', 'upload', pop),
        nativeButton(s, 'stats', 'stats', pop), classic);
    if (hasPendingExtras(api())) group.append(button(s.tr('reviewExtras'), () => { pop.close(); reviewExtras(s); }, 'note'));
    const prefs = make('div', 'pmx-stack pmx-settings');
    for (const key of Object.keys(switches) as (keyof typeof switches)[]) {
        const target = document.getElementById(switches[key]);
        const control = make('input');
        control.type = 'checkbox';
        if (target instanceof HTMLInputElement) {
            control.checked = target.checked;
            control.onchange = () => {
                target.checked = control.checked;
                target.dispatchEvent(new Event('input', { bubbles: true }));
            };
        } else control.disabled = true;
        const label = make('label', 'pmx-option');
        label.append(control, make('span', '', s.tr(key)));
        prefs.append(label);
    }
    const foot = make('div', 'pmx-line pmx-end pmx-wrap');
    foot.append(nativeButton(s, 'originalHelp', 'help', pop));
    pop.append(make('h4', '', s.tr('global')), prefs, make('h4', '', s.tr('fileBackup')), group, foot);
    pop.showModal();
}

function contactList(s: Library, pop: HTMLDialogElement, contacts: ReturnType<typeof links>['contacts'], active: boolean) {
    const linked = make('div', 'pmx-line pmx-wrap pmx-names');
    linked.append(make('span', 'pmx-muted', s.tr('contact')));
    // 酒馆会略过失效连接。按头像文件名或群组 ID 匹配原生按钮，不能靠数组位置配对。
    const targets = { character: new Map<string, HTMLElement>(), group: new Map<string, HTMLElement>() };
    if (active) {
        const ctx = api();
        for (const el of document.querySelectorAll<HTMLElement>(
            '#persona_connections_list .avatar.character_select, #persona_connections_list .avatar.group_select',
        )) {
            const { chid, grid } = el.dataset;
            if (grid != null) targets.group.set(grid, el);
            else if (chid != null) {
                const avatar = ctx.characters[Number(chid)]?.avatar;
                if (avatar) targets.character.set(avatar, el);
            }
        }
    }
    const counts = new Map<string, number>();
    const key = (name: string) => name.trim().normalize('NFC').toLocaleLowerCase();
    for (const { name, missing } of contacts) {
        if (!missing) counts.set(key(name), (counts.get(key(name)) ?? 0) + 1);
    }
    for (const { name, type, id, missing } of contacts) {
        const kind = s.tr(type === 'group' ? 'contactGroup' : 'contactCharacter');
        const label = missing ? [s.tr('contactMissing'), kind, id].join(' · ')
            : counts.get(key(name)) === 1 ? name : [name, kind, id].join(' · ');
        const target = targets[type].get(id);
        if (missing || !target) {
            linked.append(make('span', 'pmx-tag', label));
            continue;
        }
        // 放弃草稿的确认框打开期间，也可能发生角色改名或列表重排。
        const ready = () => {
            const ctx = api();
            const valid = type === 'group' ? target.dataset.grid === id && ctx.groups.some(g => g.id === id)
                : ctx.characters[Number(target.dataset.chid)]?.avatar === id;
            if (target.isConnected !== false && valid) return true;
            s.note(s.tr('staleAction'), true);
            return false;
        };
        linked.append(button(label, () => {
            pop.close();
            s.leave(() => target.click(), ready);
        }, undefined, 'pmx-tag'));
    }
    return linked;
}

export function actions(s: Library, id: string) {
    const pop = s.popup(s.tr('actions'), 'pmx-tools');
    const heading = make('h4', 'pmx-person-heading', s.form.user.name);
    const manage = make('div', 'pmx-toolgrid');
    const copy = button(s.tr('duplicateAction'), () => { pop.close(); s.manage(id, 'copy'); }, 'duplicate');
    const remove = button(s.tr('remove'), () => { pop.close(); s.manage(id, 'remove'); }, 'trash', 'pmx-danger');
    copy.disabled = remove.disabled = s.dirty;
    manage.append(copy, remove);
    pop.append(heading, manage);
    if (s.dirty) pop.append(make('p', 'pmx-muted', s.tr('saveFirst')));
    pop.append(make('h4', '', s.tr('connections')));
    const details = make('div');
    pop.append(details);
    const draw = () => renderConnections(s, id, pop, heading, manage, details);
    draw();
    const update = () => {
        if (!pop.open) return;
        const top = pop.scrollTop;
        const focused = document.activeElement;
        const inside = pop.contains(focused);
        // 保留关闭、复制与删除。锁的显示状态和回调必须取自同一份宿主快照。
        heading.querySelector('.pmx-active')?.remove();
        for (const control of Array.from(manage.children)) {
            if (control !== copy && control !== remove) control.remove();
        }
        details.replaceChildren();
        draw();
        if (inside && !pop.contains(focused)) pop.querySelector('button')?.focus({ preventScroll: true });
        pop.scrollTop = top;
    };
    s.refreshActions = update;
    pop.addEventListener('close', () => { if (s.refreshActions === update) delete s.refreshActions; }, { once: true });
    pop.showModal();
}

function renderConnections(s: Library, id: string, pop: HTMLDialogElement, heading: HTMLElement, manage: HTMLElement, details: HTMLElement) {
    const status = links(id);
    const active = id === s.active;
    if (active) {
        heading.append(make('span', 'pmx-active', s.tr('active')));
        const photo = s.form.art || artwork(id)
            ? button(s.tr('reframe'), () => { pop.close(); void s.openPhoto(); }, 'crop')
            : button(s.tr('originalPhoto'), () => { pop.close(); s.pickPhoto(); }, 'photo');
        const sync = syncButton(s, id, pop);
        if (!status.hasChat && !sync.disabled) {
            sync.disabled = true;
            sync.title = s.tr('syncNeedsChat');
        }
        manage.append(photo, sync);
    }
    const locks = make('div', 'pmx-locks');
    const lockSet: [Lock, Label, Glyph][] = [
        ['default', 'unsetDefault', 'home'], ['character', 'unsetCharacter', 'user'], ['chat', 'unsetChat', 'chat'],
    ];
    for (const [key, off, glyph] of lockSet) {
        const locked = status.flags[key];
        const btn = button(s.tr(locked ? off : key), () => { pop.close(); s.lock(id, key, status); }, glyph);
        btn.setAttribute('aria-pressed', String(locked));
        btn.disabled = !active || (key === 'character' && !status.hasCharacter) || (key === 'chat' && !status.hasChat);
        if (btn.disabled) btn.title = s.tr(active ? 'noChat' : 'toCurrent');
        locks.append(btn);
    }
    details.append(locks);
    if (!active) details.append(make('p', 'pmx-muted', s.tr('toCurrent')));
    else if (!status.hasChat) details.append(make('p', 'pmx-muted', s.tr(status.hasCharacter ? 'syncNeedsChat' : 'noChat')));
    if (status.contacts.length) details.append(contactList(s, pop, status.contacts, active));
    if (status.contacts.length && connectionConflicts(id, api().powerUserSettings).length) {
        details.append(make('p', 'pmx-warning', s.tr('conflictingLinks')));
    }
    if (active && status.temporary) details.append(make('p', 'pmx-warning', s.tr('temporary')));
}

export function bookButton(s: Library, id: string, world: string) {
    const el = document.querySelector<HTMLElement>('#persona_lore_button');
    const action = button(s.tr('editBook'), () => {
        if (el) void s.openBoundBook(id, world, () => el.click());
    }, 'book', '', true);
    if (!el) { action.disabled = true; action.title = s.tr('missingNative'); }
    return action;
}

export function editorTools(s: Library, area: HTMLTextAreaElement) {
    const row = make('div', 'pmx-line pmx-editor-tools');
    const count = make('span', 'pmx-muted');
    count.title = area.title = s.tr('textLimit');
    function size() {
        const length = characterCount(area.value);
        count.textContent = length.toLocaleString() + ' ' + s.tr(length === 1 ? 'oneChar' : 'charCount');
    }
    size();
    area.addEventListener('input', size);
    const compute = button(s.tr('tokens'), () => {
        const text = area.value;
        if (!text) { count.textContent = '0 tokens'; return; }
        const relevant = () => !s.abort.signal.aborted && s.panel.contains(area) && text === area.value;
        compute.disabled = true;
        void Promise.resolve().then(() => api().getTokenCountAsync(text)).then(value => {
            if (relevant()) count.textContent = value.toLocaleString() + ' tokens';
        }).catch(() => { if (relevant()) s.note(s.tr('failed'), true); }).finally(() => { compute.disabled = false; });
    }, undefined, 'pmx-ghost');
    compute.title = s.tr('privacyTokens');
    const expand = button(s.tr('editLong'), () => {
        const full = make('textarea');
        const pop = s.popup(s.tr('body'), 'pmx-expanded', () => area.value !== full.value);
        full.setAttribute('aria-label', s.tr('editLong'));
        full.title = area.title;
        full.value = area.value;
        full.maxLength = area.maxLength;
        const bar = make('div', 'pmx-line pmx-end');
        bar.append(button(s.tr('cancel'), () => pop.close()), button(s.tr('apply'), () => {
            if (area.value !== full.value) {
                area.value = full.value;
                area.dispatchEvent(new Event('input', { bubbles: true }));
            }
            pop.close();
        }, 'check', 'pmx-primary'));
        pop.append(full, make('p', 'pmx-muted', s.tr('descriptionNote')), bar);
        pop.showModal();
        full.focus();
    }, 'expand', 'pmx-ghost', true);
    row.append(count, compute, expand);
    return row;
}

export function stateIcons(s: Library, state: Record<Lock, boolean>) {
    if (!state.default && !state.chat && !state.character) return null;
    const bar = make('span', 'pmx-indicators');
    const list: [Lock, Glyph][] = [['default', 'home'], ['character', 'user'], ['chat', 'lock']];
    for (const [type, glyph] of list) {
        if (!state[type]) continue;
        const el = make('span');
        el.append(icon(glyph));
        el.title = s.tr(type);
        bar.append(el);
    }
    return bar;
}
