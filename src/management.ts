import { button, icon, make, type Glyph } from './dom.js';
import { api, linkFlags, links, type Lock } from './host.js';
import { artwork } from './art.js';
import type { Label } from './labels.js';
import type { Library } from './library.js';
import { characterCount } from './profile.js';

// 这些操作保留酒馆自己的对话框、当前聊天判断与数据格式。选择器均为固定常量。
const targets = {
    stats: '#PersonaManagement .user_stats_button',
    restore: '#personas_restore',
    sync: '#sync_name_button',
    editBook: '#persona_lore_button',
    originalHelp: '#PersonaManagement h3 a',
};
const switches = {
    notices: 'persona_show_notifications',
    multi: 'persona_allow_multi_connections',
    autoLock: 'persona_auto_lock',
};

function nativeButton(s: Library, key: keyof typeof targets, glyph: Glyph, pop?: HTMLDialogElement, small = false) {
    const el = document.querySelector<HTMLElement>(targets[key]);
    const ready = key === 'sync' ? () => {
        if (s.form.id && links(s.form.id, api(), false).hasChat) return true;
        s.note(s.tr('syncNeedsChat'), true);
        return false;
    } : undefined;
    const action = button(s.tr(key), () => {
        if (!el) return;
        if (key === 'originalHelp') { el.click(); return; }
        pop?.close();
        if (!ready || ready()) s.leave(() => el.click(), ready);
    }, glyph, '', small);
    if (!el) { action.disabled = true; action.title = s.tr('missingNative'); }
    return action;
}

export function tools(s: Library) {
    const pop = s.popup(s.tr('tools'), 'pmx-tools');
    const group = make('div', 'pmx-toolgrid');
    const fromList = button(s.tr('fromLibrary'), () => {
        pop.close();
        void import('./directory.js').then(m => m.directory(s)).catch(() => s.note(s.tr('failed'), true));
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

export function actions(s: Library, id: string) {
    const pop = s.popup(s.tr('actions'), 'pmx-tools');
    const status = links(id);
    const active = id === s.active;
    const heading = make('h4', 'pmx-person-heading', s.form.user.name);
    if (active) heading.append(make('span', 'pmx-active', s.tr('active')));
    const manage = make('div', 'pmx-toolgrid');
    const copy = button(s.tr('duplicateAction'), () => { pop.close(); s.manage(id, 'copy'); }, 'duplicate');
    const remove = button(s.tr('remove'), () => { pop.close(); s.manage(id, 'remove'); }, 'trash', 'pmx-danger');
    copy.disabled = remove.disabled = s.dirty;
    manage.append(copy, remove);
    if (active) {
        const photo = s.form.art || artwork(id)
            ? button(s.tr('reframe'), () => { pop.close(); void s.openPhoto(); }, 'crop')
            : button(s.tr('originalPhoto'), () => { pop.close(); s.pickPhoto(); }, 'photo');
        const sync = nativeButton(s, 'sync', 'swap', pop);
        if (!status.hasChat && !sync.disabled) {
            sync.disabled = true;
            sync.title = s.tr('syncNeedsChat');
        }
        manage.append(photo, sync);
    }
    pop.append(heading, manage);
    if (s.dirty) pop.append(make('p', 'pmx-muted', s.tr('saveFirst')));
    pop.append(make('h4', '', s.tr('connections')));
    const locks = make('div', 'pmx-locks');
    const lockSet: [Lock, Label, Glyph][] = [
        ['default', 'unsetDefault', 'home'], ['character', 'unsetCharacter', 'user'], ['chat', 'unsetChat', 'chat'],
    ];
    for (const [key, off, glyph] of lockSet) {
        const locked = status.flags[key];
        const btn = button(s.tr(locked ? off : key), () => { pop.close(); s.lock(id, key); }, glyph);
        btn.setAttribute('aria-pressed', String(locked));
        btn.disabled = !active || (key === 'character' && !status.hasCharacter) || (key === 'chat' && !status.hasChat);
        if (btn.disabled) btn.title = s.tr(active ? 'noChat' : 'toCurrent');
        locks.append(btn);
    }
    pop.append(locks);
    if (!active) pop.append(make('p', 'pmx-muted', s.tr('toCurrent')));
    else if (!status.hasChat) pop.append(make('p', 'pmx-muted', s.tr(status.hasCharacter ? 'syncNeedsChat' : 'noChat')));
    if (status.names.length) {
        const linked = make('div', 'pmx-line pmx-wrap pmx-names');
        linked.append(make('span', 'pmx-muted', s.tr('contact')));
        const nativeLinks = active ? [...document.querySelectorAll<HTMLElement>(
            '#persona_connections_list .avatar.character_select, #persona_connections_list .avatar.group_select',
        )] : [];
        if (nativeLinks.length) {
            const ctx = api();
            for (const target of nativeLinks) {
                const { chid, grid } = target.dataset;
                const name = chid != null ? ctx.characters[Number(chid)]?.name : ctx.groups.find(g => g.id === grid)?.name;
                if (name) linked.append(button(name, () => {
                    pop.close();
                    s.leave(() => target.click());
                }, undefined, 'pmx-tag'));
            }
        }
        if (linked.childElementCount === 1) {
            for (const name of status.names) linked.append(make('span', 'pmx-tag', name));
        }
        pop.append(linked);
    }
    if (active && status.temporary) pop.append(make('p', 'pmx-warning', s.tr('temporary')));
    pop.showModal();
}

export function bookButton(s: Library) {
    return nativeButton(s, 'editBook', 'book', undefined, true);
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
        compute.disabled = true;
        void Promise.resolve().then(() => api().getTokenCountAsync(text)).then(value => {
            if (text === area.value) count.textContent = value.toLocaleString() + ' tokens';
        }).catch(() => s.note(s.tr('failed'), true)).finally(() => { compute.disabled = false; });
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

export function stateIcons(s: Library, id: string, context: ReturnType<typeof api>) {
    const state = linkFlags(id, context);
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
