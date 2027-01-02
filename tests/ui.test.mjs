import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { EventEmitter, getEventListeners } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { Library, draft } from '../dist/library.js';
import { list } from '../dist/host.js';
import { actions, tools } from '../dist/management.js';
import { emptyProfile, extract, selectText } from '../dist/profile.js';
import { editTags } from '../dist/tags.js';
import { mount, unmount } from '../dist/main.js';
import { Translations } from '../dist/labels.js';

// Only the tree and event operations used by the panel. No browser, account or server.
class Control extends EventTarget {
    children = [];
    attrs = {};
    dataset = {};
    style = { setProperty(key, value) { this[key] = value; } };
    className = '';
    value = '';
    scrollTop = 0;
    constructor(tag) { super(); this.tag = tag; }
    get classList() {
        const names = new Set(this.className.split(/\s+/));
        const toggle = (name, on) => {
            if (on) names.add(name); else names.delete(name);
            this.className = [...names].join(' ');
        };
        return { toggle, add: name => toggle(name, true), remove: name => toggle(name, false) };
    }
    setAttribute(key, value) { this.attrs[key] = value; }
    removeAttribute(key) { delete this.attrs[key]; }
    append(...nodes) {
        for (const node of nodes) {
            if (node.tag === 'fragment') this.append(...node.children);
            else { this.children.push(node); node.parent = this; }
        }
    }
    prepend(...nodes) { this.replaceChildren(...nodes, ...this.children); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    replaceWith(next) { this.parent.replaceChildren(...this.parent.children.map(n => n === this ? next : n)); }
    remove() { this.parent?.replaceChildren(...this.parent.children.filter(n => n !== this)); }
    contains(node) { return node === this || this.children.some(n => n.contains(node)); }
    closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector); }
    setSelectionRange(start, end, direction) {
        Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction });
    }
    get childElementCount() { return this.children.length; }
    matches(selector) {
        if (selector === 'dialog[open]') return this.tag === 'dialog' && this.open;
        if (selector.startsWith('[data-')) return Object.hasOwn(this.dataset, selector.slice(6, -1));
        if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
        return this.tag === selector || '#' + this.id === selector;
    }
    querySelectorAll(selector) {
        return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    button(label) { return this.querySelectorAll('button').find(node => node.attrs['aria-label'] === label); }
    focus() { document.activeElement = this; }
    showModal() { this.open = true; }
    close(value) {
        if (!this.open) return;
        this.returnValue = value;
        this.open = false;
        this.onclose?.();
        this.dispatchEvent(new Event('close'));
    }
    click() { assert.ok(!this.disabled, this.title); this.onclick?.(); }
    typeText(value) {
        this.value = value;
        const event = new Event('input');
        this.oninput?.(event);
        this.dispatchEvent(event);
    }
}

function replaceGlobal(t, key, value) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; });
}

function setup(t, people = [{}], favorites = []) {
    const items = people.map(({ world = '', ...profile }, i) => ({
        id: i + '.png', world, user: { ...emptyProfile(), name: String.fromCharCode(65 + i), ...profile },
    }));
    const settings = { personas: {}, persona_descriptions: {} };
    for (const { id, user, world } of items) {
        settings.personas[id] = user.name;
        settings.persona_descriptions[id] = { description: user.body, lorebook: world };
    }
    const ctx = { extensionSettings: { personaManager: { favorites } }, powerUserSettings: settings,
        characters: [], groups: [], getCurrentChatId: () => undefined, saveSettingsDebounced() {},
        getWorldInfoNames: () => ['Atlas', 'Sea'] };
    const native = [], body = new Control('body');
    const globals = {
        window: Object.assign(new EventTarget(), { SillyTavern: { getContext: () => ctx, libs: {} }, setTimeout: () => 0 }),
        Element: Control, matchMedia: () => ({ matches: false }),
        document: { body, createElement: tag => new Control(tag), createElementNS: (_, tag) => new Control(tag),
            createDocumentFragment: () => new Control('fragment'), querySelector: selector => body.querySelector(selector),
            querySelectorAll: () => native, getElementById: id => body.querySelector('#' + id) },
        HTMLInputElement: class extends Control {},
        Option: class extends Control {
            constructor(text, value) { super('option'); this.textContent = text; this.value = value; }
        },
        localStorage: { getItem: () => null, setItem() {} },
    };
    for (const [key, value] of Object.entries(globals)) replaceGlobal(t, key, value);
    const words = { current: 'en', text: key => key, readable: error => error.message };
    const ui = new Library(words, () => {}, () => {});
    if (items.length) {
        ui.modal.append(ui.panel);
        ui.modal.showModal();
        ui.active = items[0].id;
        ui.items = items;
        ui.form = draft(items[0]);
        ui.draw();
    }
    return { ui, ctx, settings, words, native };
}

test('legacy avatar extras have a visible review path, explicit confirmation and a clean gallery afterward', async t => {
    const { ui, ctx, settings } = setup(t, []);
    const id = 'user-default.png', notes = '<script>private</script>';
    const art = { key: 'ab'.repeat(16), format: 'png', width: 8, height: 8, crop: { x: 2, y: 1, size: 5 }, scaled: false };
    settings.personas[id] = 'A';
    settings.persona_descriptions[id] = { description: 'new' };
    ctx.extensionSettings.personaManager = { cardInfo: { [id]: { notes, tags: ['old'] } }, illustrations: { [id]: art }, favorites: [id] };
    let saves = 0;
    ctx.saveSettingsDebounced = () => { saves++; };
    ui.modal.append(ui.panel);
    ui.modal.showModal();
    ui.active = id;
    ui.items = list();
    ui.form = draft(ui.items[0]);
    ui.draw();
    assert.equal(ui.form.user.notes, undefined);
    assert.equal(ui.panel.querySelector('script'), null);
    assert.ok(ui.panel.querySelectorAll('img').every(img => !img.src?.includes(art.key)));
    ui.panel.button('reviewExtras').click();
    let review = ui.modal.querySelector('dialog[open]');
    assert.equal(review.querySelector('.pmx-read').textContent, notes);
    assert.equal(review.querySelector('script'), null);
    assert.equal(review.querySelector('img').src, '/user/images/Persona-Manager/' + art.key + '.png');
    review.button('attachExtras').click();
    ui.modal.querySelector('dialog[open]').button('cancel').click();
    assert.equal(saves, 0);
    assert.equal(ui.form.user.notes, undefined);
    tools(ui);
    ui.modal.querySelector('dialog[open]').button('reviewExtras').click();
    review = ui.modal.querySelector('dialog[open]');
    review.button('attachExtras').click();
    ui.modal.querySelector('dialog[open]').button('attachExtras').click();
    await tick();
    assert.equal(saves, 1);
    assert.equal(ui.form.user.notes, notes);
    assert.deepEqual(ui.form.user.tags, ['old']);
    assert.deepEqual([...ui.favorite], [id]);
    assert.equal(ui.panel.button('reviewExtras'), undefined);
    assert.equal(ui.alert.textContent, 'extrasRecovered');
    assert.equal(ui.dirty, false);
    assert.ok(ui.panel.querySelectorAll('img').some(img => img.src?.includes(art.key)));
});

test('review keeps old data visible and waits for a native row even when the final description is blank', async t => {
    const { ui, ctx, settings } = setup(t);
    const id = '0.png', entry = { cardInfo: { notes: 'Keep me' } };
    ctx.extensionSettings.personaManager.unlinked = { [id]: [entry] };
    delete settings.persona_descriptions[id];
    let saves = 0;
    ctx.saveSettingsDebounced = () => { saves++; };
    const review = () => {
        ui.items = list();
        ui.form = draft(ui.items[0]);
        ui.draw();
        ui.panel.button('reviewExtras').click();
        return ui.modal.querySelector('dialog[open]');
    };
    const waiting = review();
    assert.equal(waiting.querySelector('.pmx-read').textContent, 'Keep me');
    assert.ok(waiting.querySelectorAll('.pmx-warning').some(w => w.textContent === 'extrasPending'));
    assert.equal(waiting.button('attachExtras'), undefined);
    assert.equal(Object.hasOwn(settings.persona_descriptions, id), false);
    assert.equal(saves, 0);
    waiting.close();
    settings.persona_descriptions[id] = { description: '' };
    review().button('attachExtras').click();
    ui.modal.querySelector('dialog[open]').button('attachExtras').click();
    await tick();
    assert.equal(ui.form.user.notes, 'Keep me');
    assert.equal(ui.alert.textContent, 'extrasRecovered');
    assert.equal(saves, 1);
});

test('opening the native drawer supersedes a pending launch without invalidating its entry or a later request', async t => {
    const { ctx, words } = setup(t, []);
    ctx.getCurrentLocale = () => 'en';
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => '' } } };
    const query = document.querySelector;
    let pending;
    t.mock.method(Translations, 'open', () => pending.promise);
    for (const route of ['stay', 'close', 'reopen']) {
        let native = false;
        const hook = new Control('button'), dock = new Control('div');
        document.querySelector = selector => {
            if (selector === '#persona-management-button > .drawer-toggle') return hook;
            if (selector === '#persona-management-button h3') return { parentElement: dock };
            if (selector === '#PersonaManagement.openDrawer') return native ? dock : null;
            return query(selector);
        };
        const press = (shiftKey = false) => {
            const event = Object.assign(new Event('click', { cancelable: true }), { shiftKey });
            if (hook.dispatchEvent(event)) native = !native;
        };
        pending = Promise.withResolvers();
        mount();
        try {
            press();
            await tick();
            press(true);
            assert.ok(native);
            if (route !== 'stay') press();
            if (route === 'reopen') press();
            pending.resolve(words);
            await tick();
            assert.equal(native, route === 'stay');
            assert.equal(document.body.querySelectorAll('#pmx-window').length, Number(route === 'reopen'));
            assert.equal(dock.querySelectorAll('.pmx-entry').length, 1);
            if (route === 'stay') {
                dock.button('brand').click();
                await tick();
                assert.ok(document.getElementById('pmx-window')?.open);
            }
        } finally { unmount(); }
    }
});

test('persona changes refresh a live menu, gallery, book and draft buttons without replacing editor inputs', async t => {
    const { ctx, words } = setup(t, [{ name: '同名', world: 'Atlas' }, { name: '同名', world: 'Sea' }]);
    let current = '0.png';
    ctx.chatMetadata = { persona: current };
    ctx.getCurrentChatId = () => 'chat';
    ctx.characters = [{ avatar: 'a.png' }];
    ctx.characterId = 0;
    ctx.eventTypes = { PERSONA_CHANGED: 'persona' };
    ctx.eventSource = new EventEmitter();
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => current } } };
    const ui = new Library(words, () => {}, () => {});
    await ui.open();
    const search = ui.panel.querySelector('.pmx-find').querySelector('input');
    search.typeText('同名');
    await tick();
    const form = ui.form, area = ui.panel.querySelector('#pmx-description');
    const scroll = ui.panel.querySelector('.pmx-scroll'), items = ui.panel.querySelector('.pmx-items');
    const [first, second] = items.querySelectorAll('.pmx-tile');
    const active = node => node.querySelector('.pmx-switch').disabled;
    const label = node => node.querySelector('.pmx-tile-body').attrs['aria-label'];
    area.typeText('未保存内容');
    area.selectionStart = 1;
    area.selectionEnd = 4;
    area.scrollTop = 8;
    scroll.scrollTop = 57;
    items.scrollTop = 73;
    area.focus();
    const change = async id => {
        current = ctx.chatMetadata.persona = id;
        ctx.eventSource.emit('persona', id);
        await tick();
    };
    assert.ok(ui.panel.button('editBook'));
    await change('1.png');
    assert.ok(document.activeElement === area);
    assert.ok(!active(first) && active(second) && first.matches('.is-selected'));
    assert.ok(second.matches('.is-active') && !first.matches('.is-active'));
    assert.match(label(second), /#2.*active$/);
    assert.doesNotMatch(label(first), /active$/);
    assert.equal(ui.panel.button('editBook'), undefined);
    assert.equal(ui.panel.querySelector('[data-use]').title, 'saveUse');
    assert.equal(ui.panel.querySelector('.pmx-active'), null);
    actions(ui, form.id);
    const menu = ui.modal.querySelector('dialog[open]');
    const close = menu.button('close');
    menu.scrollTop = 19;
    close.focus();
    await change('0.png');
    assert.ok(menu.querySelector('.pmx-active') && ui.panel.querySelector('.pmx-active'));
    assert.ok(!menu.button('unsetChat').disabled && menu.button('sync'));
    assert.ok(ui.panel.button('editBook') && !ui.panel.querySelector('[data-use]'));
    await change('1.png');
    assert.ok(menu.open && !menu.querySelector('.pmx-active') && !menu.button('sync'));
    assert.ok(menu.querySelector('.pmx-locks').querySelectorAll('button').every(btn => btn.disabled));
    assert.ok(document.activeElement === close);
    assert.equal(menu.scrollTop, 19);
    assert.ok(ui.form === form && ui.dirty && ui.form.id === '0.png');
    assert.ok(area === ui.panel.querySelector('#pmx-description') && items === ui.panel.querySelector('.pmx-items'));
    assert.deepEqual([area.value, area.selectionStart, area.selectionEnd, area.scrollTop], ['未保存内容', 1, 4, 8]);
    assert.deepEqual([scroll.scrollTop, items.scrollTop, search.value, ui.filter], [57, 73, '同名', '同名']);
    menu.close();
    assert.equal(ui.refreshActions, undefined);
    ui.modal.close();
    assert.equal(ctx.eventSource.listenerCount('persona'), 0);
});

test('deleting the active native avatar withdraws sync and locks until the same-name successor is selected', async t => {
    const { watchConnections } = await import('../dist/connections.js');
    const { ctx, settings, words } = setup(t, [{ name: '梨' }, { name: '梨' }]);
    let avatar = '0.png';
    const writes = [];
    ctx.name1 = '梨';
    ctx.getCurrentChatId = () => 'chat';
    ctx.characterId = 0;
    ctx.characters = [{ avatar: 'friend.png' }];
    ctx.eventTypes = { PERSONA_CHANGED: 'persona', PERSONA_DELETED: 'delete' };
    ctx.eventSource = new EventEmitter();
    ctx.SlashCommandParser = { commands: {
        'persona-get': { callback: () => settings.personas[avatar] ? avatar : '1.png' },
        'persona-sync': { callback: () => writes.push(avatar) },
    } };
    t.after(watchConnections());
    const ui = new Library(words, () => {}, () => {});
    await ui.open();
    let confirm;
    ui.confirm = (_, __, run) => { confirm = run; };
    actions(ui, ui.active);
    ui.modal.querySelector('dialog[open]').button('sync').click();
    delete settings.personas[avatar];
    delete settings.persona_descriptions[avatar];
    ctx.eventSource.emit('delete', { avatarId: avatar });
    await tick();
    assert.equal(ui.active, '');
    confirm();
    await tick();
    assert.deepEqual(writes, []);
    ui.modal.close();
    const reopened = new Library(words, () => {}, () => {});
    await reopened.open();
    assert.equal(reopened.active, '');
    assert.equal(reopened.form.id, '1.png');
    actions(reopened, reopened.form.id);
    const menu = reopened.modal.querySelector('dialog[open]');
    assert.equal(menu.button('sync'), undefined);
    assert.ok(menu.querySelector('.pmx-locks').querySelectorAll('button').every(btn => btn.disabled));
    avatar = '1.png';
    ctx.eventSource.emit('persona', avatar);
    await tick();
    assert.equal(reopened.active, avatar);
    assert.ok(menu.button('sync') && !menu.button('chat').disabled);
    reopened.modal.close();
});

test('lock-only events update visible owners and the live action without touching a draft or requerying identity', async t => {
    const { ctx, settings, words } = setup(t, [{}, {}, {}]);
    let reads = 0;
    ctx.chatMetadata = {};
    ctx.getCurrentChatId = () => 'chat';
    ctx.characterId = 0;
    ctx.characters = [{ avatar: 'friend.png' }];
    ctx.eventTypes = { PERSONA_LOCK_CHANGED: 'lock' };
    ctx.eventSource = new EventEmitter();
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => { reads++; return '0.png'; } } } };
    settings.default_persona = '2.png';
    const link = { type: 'character', id: 'friend.png' };
    settings.persona_descriptions['1.png'].connections = [link];
    const ui = new Library(words, () => {}, () => {});
    await ui.open();
    const form = ui.form, area = ui.panel.querySelector('#pmx-description');
    const list = ui.panel.querySelector('.pmx-items'), cards = list.querySelectorAll('.pmx-tile');
    const marks = () => cards.map(tile => tile.querySelector('.pmx-indicators')?.children.map(icon => icon.title) ?? []);
    const other = cards[2].querySelector('.pmx-indicators');
    area.typeText('unfinished');
    area.selectionStart = 2;
    list.scrollTop = 90;
    actions(ui, form.id);
    const menu = ui.modal.querySelector('dialog[open]');
    menu.scrollTop = 32;
    menu.button('chat').focus();
    ctx.chatMetadata.persona = '0.png';
    ctx.eventSource.emit('lock', { type: 'chat' });
    assert.deepEqual(marks(), [['chat'], ['character'], ['default']]);
    assert.equal(cards[2].querySelector('.pmx-indicators'), other);
    assert.ok(menu.contains(document.activeElement));
    assert.equal(menu.button('unsetChat').attrs['aria-pressed'], 'true');
    settings.persona_descriptions['1.png'].connections = [];
    settings.persona_descriptions['0.png'].connections = [link];
    ctx.eventSource.emit('lock', { type: 'character' });
    settings.default_persona = '1.png';
    ctx.eventSource.emit('lock', { type: 'default' });
    assert.deepEqual(marks(), [['character', 'chat'], ['default'], []]);
    assert.equal(menu.button('unsetCharacter').attrs['aria-pressed'], 'true');
    assert.equal(menu.button('default').attrs['aria-pressed'], 'false');
    assert.equal(menu.scrollTop, 32);
    assert.equal(list.scrollTop, 90);
    assert.equal(ui.panel.querySelector('#pmx-description'), area);
    assert.ok(form === ui.form && ui.dirty);
    assert.deepEqual([area.value, area.selectionStart, reads], ['unfinished', 2, 1]);
    let clicked;
    ui.lock = (id, type, status) => { clicked = [id, type, status.flags.chat]; };
    menu.button('unsetChat').click();
    assert.deepEqual(clicked, ['0.png', 'chat', true]);
    ui.modal.close();
    assert.deepEqual(ctx.eventSource.eventNames(), []);
});

for (const outcome of ['missing chat', 'missing default', 'unchanged', 'notified', 'closed']) {
    test('opening during the native avatar check reconciles locks once: ' + outcome, async t => {
        const { watchConnections } = await import('../dist/connections.js');
        const { ctx, settings, words } = setup(t, [{}, {}]);
        const events = ctx.eventSource = new EventEmitter();
        events.makeFirst = events.prependListener;
        ctx.eventTypes = { CHAT_CHANGED: 'chat', PERSONA_LOCK_CHANGED: 'lock' };
        ctx.characterId = 0;
        ctx.characters = [{ avatar: 'friend.png' }];
        ctx.getCurrentChatId = () => 'chapter';
        ctx.chatMetadata = { persona: outcome === 'missing chat' || outcome === 'closed' ? '1.png' : '0.png' };
        if (outcome === 'missing default') settings.default_persona = '1.png';
        if (outcome === 'notified') delete ctx.chatMetadata.persona;
        let reads = 0;
        ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => { reads++; return '0.png'; } } } };
        const avatars = Promise.withResolvers(), started = Promise.withResolvers();
        events.on('chat', async () => {
            started.resolve();
            await avatars.promise;
            if (ctx.chatMetadata.persona === '1.png') delete ctx.chatMetadata.persona;
            if (settings.default_persona === '1.png') settings.default_persona = null;
            if (outcome === 'notified') {
                ctx.chatMetadata.persona = '0.png';
                events.emit('lock', { type: 'chat' });
            }
        });
        t.after(watchConnections());
        // Match the host: snapshot the listeners before the library opens, then await them in order.
        const loaded = (async () => { for (const handler of events.listeners('chat')) await handler('chapter'); })();
        await started.promise;
        const ui = new Library(words, () => {}, () => {});
        await ui.open();
        const list = ui.panel.querySelector('.pmx-items'), area = ui.panel.querySelector('#pmx-description');
        const other = list.querySelectorAll('.pmx-tile')[1];
        const marks = () => other.querySelector('.pmx-indicators')?.children.map(icon => icon.title) ?? [];
        area.typeText('draft');
        list.scrollTop = 58;
        actions(ui, ui.active);
        const menu = ui.modal.querySelector('dialog[open]');
        menu.scrollTop = 12;
        const close = menu.button('close');
        close.focus();
        const redraw = ui.refreshActions;
        let updates = 0;
        ui.refreshActions = () => { updates++; redraw(); };
        if (outcome === 'missing chat') {
            assert.deepEqual(marks(), ['chat']);
            assert.equal(menu.querySelector('.pmx-warning').textContent, 'temporary');
        }
        if (outcome === 'missing default') assert.deepEqual(marks(), ['default']);
        if (outcome === 'closed') ui.modal.close();
        avatars.resolve();
        await loaded;
        assert.equal(reads, 1);
        assert.equal(updates, outcome === 'unchanged' || outcome === 'closed' ? 0 : 1);
        if (outcome === 'closed') return;
        assert.deepEqual(marks(), []);
        assert.equal(menu.querySelector('.pmx-warning'), null);
        assert.ok(menu.button(ctx.chatMetadata.persona ? 'unsetChat' : 'chat'));
        assert.ok(ui.dirty && ui.panel.querySelector('#pmx-description') === area && document.activeElement === close);
        assert.deepEqual([area.value, list.scrollTop, menu.scrollTop], ['draft', 58, 12]);
        ui.modal.close();
    });
}

test('initial, out-of-order and closed-window identity queries cannot overwrite a newer selection', async t => {
    const { ctx, words } = setup(t, [{}, {}, {}]);
    ctx.eventTypes = { PERSONA_CHANGED: 'persona' };
    ctx.eventSource = new EventEmitter();
    const initial = Promise.withResolvers(), delayed = Promise.withResolvers(), closed = Promise.withResolvers();
    let current = initial.promise;
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => current } } };
    const ui = new Library(words, () => {}, () => {});
    const started = ui.open();
    const notify = value => { current = value; ctx.eventSource.emit('persona', 'stale.png'); };
    notify('1.png');
    await tick();
    initial.resolve('0.png');
    await started;
    assert.equal(ui.form.id, '1.png');
    notify(delayed.promise);
    notify('2.png');
    await tick();
    delayed.resolve('0.png');
    await tick();
    assert.equal(ui.active, '2.png');
    assert.equal(ui.form.id, '1.png');
    notify(closed.promise);
    ui.modal.close();
    closed.resolve('0.png');
    await tick();
    assert.equal(ui.active, '2.png');
    assert.equal(ctx.eventSource.listenerCount('persona'), 0);
});

test('a closed panel releases file drops and identity events before a delayed close notification', async t => {
    const { ctx, words } = setup(t, [{}]);
    ctx.eventTypes = { PERSONA_CHANGED: 'persona' };
    ctx.eventSource = new EventEmitter();
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => '0.png' } } };
    const ui = new Library(words, () => {}, () => {});
    let releases = 0;
    ui.releasePhoto = () => { releases++; };
    await ui.open();
    const drag = () => window.dispatchEvent(Object.assign(new Event('dragover', { cancelable: true }),
        { dataTransfer: { types: ['Files'] } }));
    assert.equal(drag(), false);
    ui.modal.onbeforetoggle?.({ newState: 'closed' });
    ui.modal.open = false;
    assert.equal(drag(), true);
    await tick();
    assert.equal(ctx.eventSource.listenerCount('persona'), 0);
    assert.equal(document.getElementById('pmx-window'), null);
    assert.equal(releases, 1);
    ui.modal.onclose?.();
    assert.equal(releases, 1);
});

test('a stale gallery cannot switch to an overwritten record even if its text matches', async t => {
    const { ui, settings } = setup(t, [{}, {}]);
    ui.items = list();
    const selected = ui.items[1];
    settings.persona_descriptions[selected.id] = { ...settings.persona_descriptions[selected.id] };
    ui.switchTo(selected);
    await tick();
    assert.equal(ui.alert.textContent, 'stalePersona');
    assert.equal(ui.active, '0.png');
    assert.equal(ui.modal.open, true);
    assert.notEqual(ui.items[1], selected);
});

test('an open export dialog cannot combine an old profile with a replacement portrait', async t => {
    const { ui, settings } = setup(t);
    ui.items = list();
    ui.form = draft(ui.items[0]);
    ui.draw(true);
    let reads = 0;
    ui.read = () => { reads++; throw Error('unexpected read'); };
    ui.export();
    const pop = ui.modal.querySelector('.pmx-export');
    settings.persona_descriptions[ui.form.id] = { description: 'replacement' };
    pop.button('download').click();
    await tick();
    assert.equal(reads, 0);
    assert.equal(ui.alert.textContent, 'stalePersona');
    assert.equal(ui.form.user.body, 'replacement');
});

test('an avatar change blocks ordinary portrait delivery, other personas and cancellation leave no listeners', async t => {
    const { ui, ctx } = setup(t);
    ctx.eventTypes = { PERSONA_UPDATED: 'update', PERSONA_DELETED: 'delete', PERSONA_CREATED: 'create' };
    const events = ctx.eventSource = new EventEmitter();
    let reads = 0, delivered = 0;
    ui.read = async () => {
        reads++;
        events.emit('update', ui.form.id);
        return { png: new Blob() };
    };
    ctx.characterCards = { import: async () => { delivered++; return ['ok']; } };
    ui.export();
    assert.equal(events.listenerCount('update'), 1);
    ui.modal.querySelector('.pmx-export').close();
    assert.deepEqual(events.eventNames(), []);
    ui.export();
    events.emit('update', ui.form.id);
    ui.modal.querySelector('.pmx-export').button('download').click();
    await tick();
    assert.equal(ui.alert.textContent, 'stalePortrait');
    assert.equal(reads, 0);
    assert.deepEqual(events.eventNames(), []);
    ui.export();
    events.emit('delete', { avatarId: 'unrelated.png' });
    ui.modal.querySelector('.pmx-export').button('toLibrary').click();
    await tick();
    assert.equal(reads, 1);
    assert.equal(delivered, 0);
    assert.equal(ui.alert.textContent, 'stalePortrait');
    assert.deepEqual(events.eventNames(), []);
    ui.export();
    ui.abort.abort();
    assert.deepEqual(events.eventNames(), []);
});

test('busy character imports never reach the host and preserve only genuine unconfirmed receipts', async t => {
    const { ui, ctx } = setup(t);
    let busy = true, busyWhileReading = false, attempts = 0, reads = 0;
    ctx.isGenerating = () => busy;
    ctx.characterCards = { import: async () => {
        if (++attempts === 1) throw Error('lost receipt');
        return ['ok'];
    } };
    ui.read = async () => {
        reads++;
        if (busyWhileReading) busy = true;
        return { png: new Blob() };
    };
    const add = async retry => {
        ui.export();
        ui.modal.button('toLibrary').click();
        const check = ui.modal.button('checkedRetry');
        assert.equal(!!check, retry);
        check?.click();
        await tick();
    };
    await add(false);
    assert.deepEqual([ui.alert.textContent, attempts, reads], ['characterBusy', 0, 0]);
    busy = false;
    busyWhileReading = true;
    await add(false);
    assert.deepEqual([ui.alert.textContent, attempts, reads], ['characterBusy', 0, 1]);
    busy = busyWhileReading = false;
    await add(false);
    assert.deepEqual([ui.alert.textContent, attempts], ['characterUnknown', 1]);
    busy = true;
    await add(true);
    assert.deepEqual([ui.alert.textContent, attempts], ['characterBusy', 1]);
    delete ctx.isGenerating; // Older hosts can still deliver after an explicit retry.
    await add(true);
    assert.deepEqual([ui.modal.open, attempts], [false, 2]);
});

test('a body change during the image read reports the actual conflict before the picture warning', async t => {
    const { ui, ctx, settings } = setup(t);
    const task = ui.task.bind(ui);
    let finished;
    ui.task = fn => finished = task(fn);
    ctx.eventTypes = { PERSONA_UPDATED: 'update' };
    ctx.eventSource = new EventEmitter();
    t.mock.method(globalThis, 'fetch', async () => {
        settings.persona_descriptions[ui.form.id].description = 'another version';
        ctx.eventSource.emit('update', ui.form.id);
        return new Response(new Blob(['unused'], { type: 'image/png' }));
    });
    ui.export();
    ui.modal.querySelector('.pmx-export').button('download').click();
    await finished;
    assert.equal(ui.form.user.body, 'another version');
    assert.equal(ui.alert.textContent, 'stalePersona');
    assert.deepEqual(ctx.eventSource.eventNames(), []);
});

test('a cancelled export cannot redraw the next draft if the portrait arrives late', async t => {
    const { ui, ctx } = setup(t, [{}, {}]);
    ctx.eventTypes = { PERSONA_UPDATED: 'changed' };
    ctx.eventSource = new EventEmitter();
    const response = Promise.withResolvers();
    let signal;
    t.mock.method(globalThis, 'fetch', (url, options) => {
        assert(url.includes('0.png'));
        signal = options.signal;
        return response.promise;
    });
    ui.export();
    ui.modal.querySelector('.pmx-export').button('download').click();
    await tick();
    ctx.eventSource.emit('changed', '0.png');
    ui.close();
    await tick();
    assert(signal.aborted && !ui.loading);
    assert.equal(ctx.eventSource.listenerCount('changed'), 0);
    ui.select(ui.items[1]);
    const box = ui.panel.querySelector('#pmx-description');
    box.typeText('B partial draft');
    box.focus();
    Object.assign(box, { selectionStart: 3, selectionEnd: 7, scrollTop: 87 });
    response.resolve(new Response('late', { headers: { 'Content-Length': '4' } }));
    await tick();
    assert.equal(ui.panel.querySelector('#pmx-description'), box);
    assert.equal(document.activeElement, box);
    assert.deepEqual([box.selectionStart, box.selectionEnd, box.scrollTop], [3, 7, 87]);
    assert.equal(ui.form.user.body, 'B partial draft');
});

test('a change in validity alone invalidates an open export', async t => {
    const { ui, settings } = setup(t, [{ title: '12' }]);
    const desc = settings.persona_descriptions[ui.form.id];
    desc.title = '12';
    ui.export();
    desc.title = 12;
    ui.modal.querySelector('.pmx-export').button('download').click();
    await tick();
    assert.equal(ui.alert.textContent, 'stalePersona');
    assert.equal(ui.form.base.invalid, true);
    ui.export();
    assert.equal(ui.alert.textContent, 'invalidProfile');
});

test('a successful import dismisses only the previous failure of the same kind', async t => {
    const { ui } = setup(t);
    const fail = async () => { throw Error('noCard'); };
    await ui.task(fail, 'card');
    assert.equal(ui.alert.textContent, 'noCard');
    await ui.task(async () => {}, 'book');
    assert.equal(ui.alert.hidden, false);
    await ui.task(async () => {}, 'card');
    assert.equal(ui.alert.hidden, true);
    await ui.task(fail, 'book');
    await ui.task(async () => ui.note('new message'), 'book');
    assert.equal(ui.alert.hidden, false);
    assert.equal(ui.alert.textContent, 'new message');
});

test('replacing a draft clears its own validation error and a later same-name selection clears the save notice', async t => {
    const { ui, ctx, words } = setup(t, [{ name: 'Rain' }, { name: 'Rain' }]);
    ctx.getCurrentLocale = () => 'en';
    words.choose = async choice => { words.current = choice; return true; };
    ui.select();
    ui.form.user.body = 'unfinished';
    ui.change();
    ui.save(false);
    await tick();
    assert.equal(ui.alert.textContent, 'noName');
    ui.read = async () => ({ card: { profile: { ...emptyProfile(), name: 'Birch' }, personality: '' }, png: new Blob() });
    ui.openCard(new File([], 'valid.png'));
    ui.modal.button('cancel').click();
    assert.equal(ui.form.user.body, 'unfinished');
    assert.equal(ui.alert.hidden, false);
    ui.openCard(new File([], 'valid.png'));
    ui.modal.button('discardYes').click();
    await tick();
    assert.equal(ui.form.user.name, 'Birch');
    assert.ok(ui.alert.hidden && !ui.alert.matches('.pmx-bad'));
    await ui.chooseLanguage('zh-cn');
    assert.equal(ui.alert.textContent, '');
    ui.select(ui.items[0]);
    ui.modal.button('discardYes').click();
    ui.note('saved · Rain');
    ui.select(ui.items[1]);
    assert.equal(ui.form.id, '1.png');
    assert.ok(ui.alert.hidden && !ui.alert.textContent);
});

test('removing tags preserves typed text and rechecks capacity before applying a batch', t => {
    const tags = Array.from({ length: 128 }, (_, i) => 't' + i);
    const { ui } = setup(t, [{ tags }]);
    editTags(ui, false, () => {});
    const pop = ui.modal.querySelector('.pmx-tag-dialog');
    const input = pop.querySelector('input'), alert = pop.querySelector('.pmx-warning');
    input.typeText('春季，海图');
    pop.button('addTag').click();
    assert.equal(alert.hidden, false);
    for (const enough of [false, true]) {
        pop.querySelector('.pmx-tag-chosen').click();
        assert.equal(input.value, '春季，海图');
        assert.equal(alert.hidden, enough);
    }
    pop.button('apply').click();
    assert.deepEqual(ui.form.user.tags, [...tags.slice(2), '春季', '海图']);
    assert.equal(ui.items[0].user.tags, tags);
});

test('removing a tag while typing retains the pending addition, selecting a suggestion consumes the search', t => {
    const { ui } = setup(t, [{ tags: ['Old', 'Sea'] }]);
    editTags(ui, false, () => {});
    const pop = ui.modal.querySelector('.pmx-tag-dialog'), input = pop.querySelector('input');
    input.typeText('海图');
    pop.querySelector('.pmx-tag-chosen').click();
    assert.equal(input.value, '海图');
    pop.button('addTag').click();
    input.typeText('Ol');
    pop.querySelector('.pmx-tag-options').button('Old').click();
    assert.equal(input.value, '');
    input.typeText('Sea');
    pop.querySelector('.pmx-tag-options').button('Sea').click();
    assert.equal(input.value, '');
    pop.button('apply').click();
    assert.deepEqual(ui.form.user.tags, ['海图', 'Old']);
});

test('removing a tag searched by full or partial text consumes the query without creating new tags', t => {
    const { ui } = setup(t, [{ tags: ['雨伞', 'A,B', 'Café', 'keep'] }]);
    editTags(ui, false, () => {});
    const pop = ui.modal.querySelector('.pmx-tag-dialog'), input = pop.querySelector('input');
    for (const term of ['雨', 'a,b', 'Cafe\u0301']) {
        input.typeText(term);
        pop.querySelector('.pmx-tag-chosen').click();
        assert.equal(input.value, '');
    }
    pop.button('apply').click();
    assert.deepEqual(ui.form.user.tags, ['keep']);
    assert.deepEqual(ui.items[0].user.tags, ['雨伞', 'A,B', 'Café', 'keep']);
});

test('removing a selected tag excludes all equivalent pending entries without dropping other or partial tags', t => {
    const { ui } = setup(t);
    for (const [name, typed, pending, expected] of [
        ['雨伞', '雨伞,', '', []],
        ['雨伞', '雨伞，雪', '雪', ['雪']],
        ['雨伞', '雪,雨伞', '雪', ['雪']],
        ['雨伞', '雨,雪', '雨,雪', ['雨', '雪']],
        ['Café', '茶，cafe\u0301，花, CAFÉ，雨', '茶，花，雨', ['茶', '花', '雨']],
        ['A,B', 'a,b', '', []],
        ['夜空，山海', '空，山', '', []],
        ['Morning,Star', 'ing,st', '', []],
        ['夜空，山海', '雨，雪', '雨，雪', ['雨', '雪']],
    ]) {
        ui.form.user.tags = [name];
        editTags(ui, false, () => {});
        const pop = ui.modal.querySelector('.pmx-tag-dialog'), input = pop.querySelector('input');
        input.typeText(typed);
        pop.querySelector('.pmx-tag-chosen').click();
        assert.equal(input.value, pending);
        pop.button('apply').click();
        assert.deepEqual(ui.form.user.tags ?? [], expected);
    }
    const rest = Array.from({ length: 127 }, (_, i) => 't' + i);
    ui.form.user.tags = ['雨伞', ...rest];
    editTags(ui, false, () => {});
    const pop = ui.modal.querySelector('.pmx-tag-dialog');
    pop.querySelector('input').typeText('雨伞，雪');
    pop.button('addTag').click();
    assert.equal(pop.querySelector('.pmx-warning').hidden, false);
    pop.querySelector('.pmx-tag-chosen').click();
    assert.equal(pop.querySelector('.pmx-warning').hidden, true);
    pop.button('apply').click();
    assert.deepEqual(ui.form.user.tags, [...rest, '雪']);
});

test('tag toggles reuse untouched controls and update multi-select and untagged state', t => {
    const { ui } = setup(t, [{ tags: ['Sea', 'Sky'] }, { tags: ['Map'] }, {}]);
    editTags(ui, false, () => {});
    const pop = ui.modal.querySelector('.pmx-tag-dialog'), options = pop.querySelector('.pmx-tag-options');
    const sky = options.button('Sky'), first = pop.querySelector('.pmx-tag-chosen');
    sky.click();
    assert.ok(first === pop.querySelector('.pmx-tag-chosen'));
    assert.ok(sky === options.button('Sky'));
    assert.equal(sky.attrs['aria-pressed'], 'false');
    assert.ok(document.activeElement === sky);
    options.button('Map').click();
    sky.click();
    pop.button('apply').click();
    assert.deepEqual(ui.form.user.tags, ['Sea', 'Map', 'Sky']);
    editTags(ui, true, () => {});
    const filter = ui.modal.querySelector('dialog[open]');
    const tray = filter.querySelector('.pmx-tag-options');
    tray.button('Sea').click();
    tray.button('Sky').click();
    const empty = () => tray.querySelector('button');
    empty().click();
    assert.equal(empty().attrs['aria-pressed'], 'true');
    assert.equal(tray.button('Sky').attrs['aria-pressed'], 'false');
    assert.equal(filter.querySelectorAll('.pmx-tag-chosen').length, 1);
    tray.button('Map').click();
    assert.equal(empty().attrs['aria-pressed'], 'false');
    assert.equal(tray.button('Map').attrs['aria-pressed'], 'true');
    filter.button('apply').click();
    assert.deepEqual(ui.tagFilter, ['Map']);
});

test('a delayed tag picker updates the active language redraw and never opens over another editor', async t => {
    const { ui, words } = setup(t);
    const old = ui.panel.querySelector('.pmx-edit-tags');
    old.click();
    words.current = 'zh-cn';
    words.text = key => 'zh-' + key;
    ui.draw();
    await import('../dist/tags.js');
    await tick();
    const pop = ui.modal.querySelector('.pmx-tag-dialog');
    pop.querySelector('input').typeText('春季');
    pop.button('zh-apply').click();
    const visible = ui.panel.querySelector('.pmx-edit-tags');
    assert.equal(visible.querySelector('.pmx-tag-text')?.textContent, '春季');
    assert.equal(visible.title, 'zh-editTags · 春季');
    assert.equal(old.title, 'addTags');
    visible.click();
    ui.popup('body', 'pmx-expanded').showModal();
    await tick();
    assert.equal(ui.modal.querySelectorAll('dialog[open]').length, 1);
});

test('legacy placement survives an editor redraw and changing back restores export', t => {
    const { ui } = setup(t, [{ position: 1 }, {}]);
    const position = () => ui.panel.querySelector('.pmx-advanced').querySelector('select');
    const move = value => { position().value = value; position().onchange(); };
    move('4');
    ui.draw();
    assert.ok(position().children.some(option => option.value === '1'));
    move('1');
    assert.equal(ui.dirty, false);
    assert.equal(ui.panel.querySelector('[data-export]').disabled, false);
    ui.form = draft(ui.items[1]);
    ui.updateEditor();
    assert.ok(!position().children.some(option => option.value === '1'));
});

test('invalid native depth and role are displayed and changing both to defaults counts as an edit', t => {
    const { ui } = setup(t, [{ position: 4, depth: 10000, role: 1.5 }]);
    const box = ui.panel.querySelector('.pmx-depth');
    const depth = box.querySelector('input'), role = box.querySelector('select');
    const warning = ui.panel.querySelector('.pmx-advanced').querySelector('.pmx-warning');
    assert.equal(depth.value, '10000');
    assert.ok(role.children.some(option => option.value === '1.5' && option.disabled));
    assert.equal(ui.dirty, false);
    depth.typeText('7');
    depth.typeText('2');
    assert.equal(warning.hidden, false);
    role.value = '0';
    role.onchange();
    assert.equal(warning.hidden, true);
    assert.equal(ui.panel.querySelector('[data-save]').disabled, false);
    assert.deepEqual([ui.form.user.depth, ui.form.user.role], [2, 0]);
    assert.deepEqual([ui.items[0].user.depth, ui.items[0].user.role], [10000, 1.5]);
});

test('redrawing a snapshot keeps natural name order and rechecks filters without sorting hidden rows', t => {
    const { ui } = setup(t, ['Card 10', 'CARD 2', 'card 2', 'Card 1', 'Card 9', 'Card 30']
        .map((name, i) => ({ name, tags: i % 2 ? ['Sea'] : [] })));
    const names = () => ui.panel.querySelectorAll('.pmx-caption').map(node => node.querySelector('strong').textContent);
    const hidden = ui.items[5];
    let reads = 0;
    Object.defineProperty(hidden.user, 'name', { get() { reads++; return 'Card 30'; } });
    ui.pageSize = 5;
    ui.draw();
    assert.deepEqual(names(), ['Card 1', 'CARD 2', 'card 2', 'Card 9', 'Card 10']);
    assert.equal(reads, 0);
    ui.starred = true;
    ui.favorite.add('2.png');
    ui.updateList();
    assert.deepEqual(names(), ['card 2']);
    ui.favorite.add('1.png');
    ui.tagFilter = ['sea'];
    ui.updateList();
    assert.deepEqual(names(), ['CARD 2']);
    ui.starred = false;
    ui.tagFilter = [];
    ui.order = 'desc';
    ui.updateList();
    assert.deepEqual(names(), ['Card 30', 'Card 10', 'Card 9', 'CARD 2', 'card 2']);
    ui.items = ui.items.slice(0, 5);
    ui.updateList();
    assert.deepEqual(names(), ['Card 10', 'Card 9', 'CARD 2', 'card 2', 'Card 1']);
});

test('a completed plain search can be narrowed but never survives a new snapshot, engine or fallback', async t => {
    const { ui } = setup(t, ['sea breeze', 'sea', 'sea mist'].map((body, i) => ({ body, tags: i ? ['sun'] : [] })));
    let scans = 0, fail = false;
    class Fuse {
        static version = '7.1.0';
        static config = { ignoreDiacritics: false };
        constructor(rows) { this.rows = rows; }
        search(term) {
            scans++;
            if (fail) throw new Error('unsupported');
            return this.rows.filter(item => item.user.body.includes(term)).map(item => ({ item, score: item.user.body.length }));
        }
    }
    window.SillyTavern.libs.Fuse = Fuse;
    const check = async (names, count) => {
        ui.updateList();
        await tick();
        assert.deepEqual(ui.panel.querySelectorAll('.pmx-caption').map(n => n.querySelector('strong').textContent), names);
        assert.equal(scans, count);
    };
    ui.filter = 'sea';
    await check(['B', 'C', 'A'], 1);
    ui.tagFilter = ['SUN'];
    await check(['B', 'C'], 1);
    ui.starred = true;
    ui.favorite.add('2.png');
    await check(['C'], 1);
    ui.starred = false;
    ui.tagFilter = [];
    ui.items = ui.items.slice(0, 2);
    await check(['B', 'A'], 2);
    Fuse.config.ignoreDiacritics = true;
    await check(['B', 'A'], 3);
    Fuse.config.ignoreDiacritics = false;
    await check(['B', 'A'], 4);
    Fuse.config.isCaseSensitive = true;
    await check(['B', 'A'], 5);
    window.SillyTavern.libs.Fuse = class extends Fuse {};
    fail = true;
    await check(['A', 'B'], 6);
    fail = false;
    await check(['B', 'A'], 7);
    ui.filter = 'breeze';
    await check(['A'], 8);
});

test('name sort and tag filters reuse only completed full searches and preserve original ties', async t => {
    const { ui } = setup(t, [
        { name:'Case 2', body:'海图 aaa', tags:['风'] },
        { name:'case 2', body:'海图', tags:['风'] },
        { name:'Case 10', body:'海图 a' },
        { name:'Guest', body:'other', tags:['风'] },
    ]);
    let scans = 0, hiddenTags = 0;
    class Fuse {
        static version = '7.1.0';
        static config = { ignoreDiacritics:false };
        constructor(rows) { this.rows = rows; }
        search(term) {
            scans++;
            return this.rows.filter(r => r.user.body.includes(term)).map(item => ({ item, score:item.user.body.length }));
        }
    }
    window.SillyTavern.libs.Fuse = Fuse;
    const sort = new Control('select');
    sort.id = 'persona_sort_order';
    document.body.append(sort);
    const check = async (names, expected) => {
        await tick();
        assert.deepEqual(ui.panel.querySelectorAll('.pmx-caption').map(n => n.querySelector('strong').textContent), names);
        assert.equal(scans, expected);
    };
    const input = ui.panel.querySelector('.pmx-find').querySelector('input');
    input.value = '海图';
    input.dispatchEvent(Object.assign(new Event('input'), { isComposing:true }));
    await tick();
    assert.equal(scans, 0);
    input.dispatchEvent(new Event('compositionend'));
    await check(['case 2','Case 10','Case 2'], 1);
    Object.defineProperty(ui.items[3].user, 'tags', { get() { hiddenTags++; return ['风']; } });
    ui.tagFilter = ['风'];
    ui.updateList();
    await check(['case 2','Case 2'], 1);
    assert.equal(hiddenTags, 0);
    ui.panel.button('descending').click();
    await check(['Case 2','case 2'], 1);
    // The old input can finish a composition after the filter replaced its list.
    input.value = 'old';
    input.dispatchEvent(new Event('compositionend'));
    assert.equal(ui.filter, '海图');
    ui.tagFilter = [];
    ui.updateList();
    await check(['Case 10','Case 2','case 2'], 1);
    ui.panel.button('ascending').click();
    await check(['Case 2','case 2','Case 10'], 1);
    assert.equal(hiddenTags, 0);
    Fuse.config.ignoreDiacritics = true;
    ui.panel.button('descending').click();
    await check(['Case 10','Case 2','case 2'], 2);
    Fuse.config.ignoreDiacritics = false;
    ui.items = [{ ...ui.items[3], user:{ ...ui.items[3].user, body:'海图' } }];
    ui.updateList();
    await check(['Guest'], 3);
});

test('empty full searches can be sorted without rescanning, but a cleared search starts fresh', async t => {
    const { ui } = setup(t, [{body:'sea'}]);
    let scans = 0;
    window.SillyTavern.libs.Fuse = class {
        static version = '7.1.0';
        search() { scans++; return []; }
    };
    ui.filter = 'missing';
    ui.updateList();
    await tick();
    ui.panel.button('descending').click();
    await tick();
    assert.equal(scans, 1);
    assert.ok(ui.panel.querySelector('.pmx-empty'));
    const search = ui.panel.querySelector('.pmx-find').querySelector('input');
    search.typeText('');
    search.typeText('missing');
    await tick();
    assert.equal(scans, 2);
});

test('paging reuses the selected position until the selection or search results change', async t => {
    const { ui } = setup(t, Array.from({ length: 80 }, (_, i) =>
        ({ name:'Card '+i, body:i < 30 ? '海图' : '山城', tags:['游记'] })));
    const probe = ui.items[60], id = probe.id;
    let reads = 0;
    Object.defineProperty(probe, 'id', { get() { reads++; return id; } });
    ui.form = draft(ui.items[79]);
    ui.tagFilter = ['游记'];
    ui.pageSize = 5;
    ui.draw(false, ui.form.id);
    assert.equal(ui.page, 15);
    const outside = () => ui.panel.className.includes('pmx-filtered-out');
    assert.equal(outside(), false);
    const before = reads;
    ui.panel.button('previousPage').click();
    ui.panel.button('previousPage').click();
    assert.equal(reads, before);
    assert.equal(outside(), false);
    const search = ui.panel.querySelector('.pmx-find').querySelector('input');
    search.typeText('海图');
    await tick();
    assert.equal(outside(), true);
    ui.form = draft(ui.items[29]);
    ui.updateEditor();
    assert.equal(outside(), false);
    search.typeText('山城');
    await tick();
    assert.equal(outside(), true);
    search.typeText('');
    assert.equal(outside(), false);
});

test('explicit name order outranks relevance across pages until the search is cleared', async t => {
    const { ui } = setup(t, ['海图 x', '海图', '海图 x y'].map(body => ({ body })));
    window.SillyTavern.libs.Fuse = class {
        constructor(items) { this.items = items; }
        search(term) { return this.items.filter(r => r.user.body.includes(term)).map(item => ({ item, score: item.user.body.length })); }
    };
    const sort = new Control('select');
    sort.id = 'persona_sort_order';
    document.body.append(sort);
    ui.pageSize = 2;
    const query = text => ui.panel.querySelector('.pmx-find').querySelector('input').typeText(text);
    const names = () => ui.panel.querySelectorAll('.pmx-caption').map(node => node.querySelector('strong').textContent);
    query('海图');
    await tick();
    assert.deepEqual(names(), ['B', 'A']);
    ui.panel.button('descending').click();
    await tick();
    assert.deepEqual(names(), ['C', 'B']);
    ui.panel.button('nextPage').click();
    assert.deepEqual(names(), ['A']);
    ui.panel.button('ascending').click();
    await tick();
    assert.deepEqual(names(), ['A', 'B']);
    ui.draw();
    await tick();
    assert.deepEqual(names(), ['A', 'B']);
    query('');
    query('海图');
    await tick();
    assert.deepEqual(names(), ['B', 'A']);
});

test('adding one favorite merges into the latest list and never restores a removed favorite', t => {
    const { ui, ctx } = setup(t, [{}, {}, {}], ['1.png']);
    ctx.extensionSettings.personaManager.favorites = ['2.png'];
    ui.panel.querySelector('.pmx-pin').click();
    assert.deepEqual([...ui.favorite], ['2.png', '0.png']);
    assert.deepEqual(ctx.extensionSettings.personaManager.favorites, ['2.png', '0.png']);
    assert.deepEqual(ui.panel.querySelectorAll('.pmx-pin').map(node => node.attrs['aria-pressed']), ['true', 'false', 'true']);
});

test('refreshing the gallery cannot rebase an open draft or its export onto a newer identity', async t => {
    const { ui, settings, ctx } = setup(t, [{ body: 'initial' }, {}]);
    const id = '0.png', calls = [];
    ctx.SlashCommandParser = { commands: {
        'persona-get': { callback: args => args.persona ?? id },
        'persona-update': { callback: args => { calls.push(args); return id; } },
    } };
    ui.items = list();
    ui.form = draft(ui.items[0]);
    ui.form.user.notes = 'local change';
    ui.change();
    settings.persona_descriptions[id].description = 'updated by native command';
    settings.personas['1.png'] = 'changed';
    ui.confirm = (_text, _button, accept) => accept();
    ui.switchTo(ui.items[1]);
    await tick();
    assert.equal(ui.alert.textContent, 'stalePersona');
    ui.save(false);
    await tick();
    assert.deepEqual(calls, []);
    assert.equal(ui.form.user.body, 'updated by native command');
    assert.equal(ui.form.user.notes, 'local change');
    ui.form.user.body = 'temporary';
    ui.change();
    settings.persona_descriptions[id] = { ...settings.persona_descriptions[id] };
    ui.switchTo(ui.items[0]);
    await tick();
    ui.form.user.body = ui.form.base.user.body;
    ui.change();
    ui.export();
    assert.equal(ui.modal.querySelector('.pmx-export'), null);
    assert.equal(ui.alert.textContent, 'stalePersona');
});

test('native restore observation is scoped to pending owners and removed when the extension stops', async t => {
    const { ui, settings, ctx } = setup(t);
    const { watchArtwork } = await import('../dist/main.js');
    const input = new Control('input'), id = '0.png';
    input.id = 'personas_restore_input';
    document.body.append(input);
    const entry = { token: 'old', cardInfo: { notes: 'Review me' } };
    ctx.extensionSettings.personaManager.unlinked = { [id]: [entry] };
    delete settings.persona_descriptions[id];
    ctx.eventTypes = { PERSONA_CREATED: 'created' };
    ctx.eventSource = new EventEmitter();
    const stop = watchArtwork();
    const details = { pmxIdentity: 'old', description: 'Old body' };
    let reads = 0;
    input.files = [{ text: async () => {
        reads++;
        return JSON.stringify({ personas: { [id]: 'Previous name' }, persona_descriptions: { [id]: details } });
    } }];
    const changed = new Event('change', { cancelable: true });
    assert.equal(input.dispatchEvent(changed), true);
    settings.persona_descriptions[id] = details;
    await tick();
    assert.equal(entry.restoreConflict, true);
    assert.equal(reads, 1);
    ui.items = list();
    ui.form = draft(ui.items[0]);
    ui.draw();
    assert.equal(ui.form.user.notes, undefined);
    ui.panel.button('reviewExtras').click();
    const pop = ui.modal.querySelector('dialog[open]');
    assert.ok(pop.querySelectorAll('.pmx-warning').some(w => w.textContent === 'restoreConflict'));
    stop();
    delete settings.persona_descriptions[id];
    delete entry.restoreConflict;
    input.dispatchEvent(new Event('change'));
    await tick();
    assert.equal(reads, 1);
});

test('a stale tile cannot favorite a replacement or a deleted persona', t => {
    const { ui, settings, ctx } = setup(t, [{}, {}]);
    for (const remove of [false, true]) {
        ui.items = list();
        ui.draw();
        settings.persona_descriptions['0.png'] = { ...settings.persona_descriptions['0.png'] };
        if (remove) delete settings.personas['0.png'];
        ui.panel.querySelector('.pmx-pin').click();
        assert.deepEqual(ctx.extensionSettings.personaManager.favorites, []);
        assert.equal(ui.alert.textContent, 'stalePersona');
    }
});

for (const filter of [true, false]) {
    test('more tags hands focus to new candidates without selecting them or stealing search input: ' + (filter ? 'filter' : 'edit'), async t => {
        const tags = Array.from({ length: filter ? 97 : 96 }, (_, i) => 'Tag-' + (i + 1));
        const { ctx, ui } = setup(t, []);
        ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => '' } } };
        await ui.open();
        ui.items = [{ user: { tags } }];
        // The system filter does not count towards the limit. A local suggestion does.
        if (!filter) {
            ui.form.fromAvatar = 'origin.png';
            ctx.tags = [{ id: 1, name: 'Local' }];
            ctx.tagMap = { 'origin.png': [1] };
        }
        editTags(ui, filter, () => {});
        const pop = ui.modal.querySelector('.pmx-tag-dialog'), options = pop.querySelector('.pmx-tag-options');
        const input = pop.querySelector('input');
        const press = modifiers => {
            const event = { key: 'Enter', ...modifiers, target: document.activeElement, defaultPrevented: false,
                preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
            event.target.onkeydown?.(event);
            pop.onkeydown(event);
            ui.modal.onkeydown(event);
            assert.ok(event.stopped);
            return event.defaultPrevented;
        };
        options.scrollTop = 86;
        for (const index of [49, 97]) {
            const more = pop.button('moreTags');
            more.focus();
            more.click();
            const candidate = pop.button('Tag-' + (filter ? index : index - 1));
            assert.ok(candidate && candidate === document.activeElement);
            assert.equal(options.scrollTop, 86);
            for (const modifiers of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) assert.ok(press(modifiers));
            assert.ok(!press({}) && !press({ isComposing: true, ctrlKey: true }) && !press({ keyCode: 229, altKey: true }));
            assert.equal(candidate.attrs['aria-pressed'], 'false');
        }
        assert.equal(pop.button('moreTags'), undefined);
        input.focus();
        input.typeText('Tag');
        pop.button('moreTags').click();
        assert.equal(document.activeElement, input);
        assert.ok(press({ ctrlKey: true }));
        assert.equal(input.value, 'Tag');
        assert.ok(pop.open && !ui.dirty);
        assert.deepEqual(ui.tagFilter, []);
        pop.close();
        ui.modal.close();
    });
}

test('loading more characters passes focus only from the removed button and keeps shortcuts in the picker', async t => {
    const { ui, ctx } = setup(t, []);
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => '' } } };
    await ui.open();
    ctx.characters = Array.from({ length: 61 }, (_, i) => ({ avatar: i + '.png', name: 'Person ' + i }));
    await ui.openDirectory();
    const pop = ui.modal.querySelector('.pmx-directory'), panel = pop.querySelector('.pmx-characters');
    const search = pop.querySelector('input');
    panel.scrollTop = 88;
    for (const index of [30, 60]) {
        const more = pop.button('more');
        more.focus();
        more.click();
        assert.ok(document.activeElement === panel.querySelectorAll('.pmx-character')[index]);
        assert.equal(panel.scrollTop, 88);
        for (const [modifiers, blocked] of [
            [{ ctrlKey: true }, true], [{ altKey: true }, true], [{ metaKey: true }, true],
            [{ ctrlKey: true, isComposing: true }, false], [{ ctrlKey: true, keyCode: 229 }, false], [{}, false],
        ]) {
            const event = { key: 'Enter', target: document.activeElement, ...modifiers, defaultPrevented: false,
                preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
            pop.onkeydown(event);
            ui.modal.onkeydown(event);
            assert.equal(event.defaultPrevented, blocked);
            assert.ok(event.stopped);
        }
    }
    assert.equal(pop.button('more'), undefined);
    search.focus();
    search.typeText('Person');
    pop.button('more').click();
    assert.ok(document.activeElement === search);
    assert.equal(panel.scrollTop, 0);
    assert.equal(search.value, 'Person');
    pop.close();
    ui.modal.close();
});

test('the character picker matches either Unicode spelling without renaming the source file', async t => {
    const { ui, ctx } = setup(t);
    const avatar = 'x-A\u030aland.png';
    ctx.characters = [{ name: 'Cafe\u0301', avatar }];
    await ui.openDirectory();
    const menu = ui.modal.querySelector('.pmx-directory');
    for (const query of ['Café', 'x-Åland', 'Cafe\u0301', 'x-A\u030aland']) {
        menu.querySelector('input').typeText(query);
        assert.equal(menu.querySelector('.pmx-characters').childElementCount, 1);
        assert.equal(menu.querySelector('small').textContent, avatar);
    }
});

test('narrow view transitions focus the visible pane without scrolling or changing the draft selection', async t => {
    const { ctx, words } = setup(t, [{}, {}]);
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => '0.png' } } };
    const focus = t.mock.method(Control.prototype, 'focus');
    for (const width of [320, 388, 680, 720, 721, 1040]) {
        const narrow = width <= 720;
        globalThis.matchMedia = query => ({ matches: query === '(max-width: 720px)' ? narrow : !narrow });
        const ui = new Library(words, () => {}, () => {});
        await ui.open();
        const click = (button, selector) => {
            button.focus();
            button.click();
            const target = document.activeElement;
            assert.ok(target === (narrow ? ui.panel.querySelector(selector) : button));
            assert.ok(ui.modal.contains(target));
            if (narrow) {
                assert.equal(target.tabIndex, -1);
                assert.deepEqual(focus.mock.calls.at(-1).arguments, [{ preventScroll: true }]);
            }
        };
        const list = ui.panel.querySelector('.pmx-items');
        list.scrollTop = 115;
        const [first, second] = list.querySelectorAll('.pmx-tile-body');
        click(first, '.pmx-editor');
        if (narrow) click(ui.panel.button('back'), '.pmx-library');
        click(second, '.pmx-editor');
        const form = ui.form, area = ui.panel.querySelector('#pmx-description'), scroll = ui.panel.querySelector('.pmx-scroll');
        area.typeText('draft');
        Object.assign(area, { selectionStart: 2, selectionEnd: 4, scrollTop: 12 });
        scroll.scrollTop = 51;
        if (narrow) {
            click(ui.panel.button('back'), '.pmx-library');
            click(ui.panel.button('resumeDraft'), '.pmx-editor');
        }
        assert.ok(form === ui.form && ui.dirty && area === ui.panel.querySelector('#pmx-description'));
        assert.deepEqual([area.value, area.selectionStart, area.selectionEnd, area.scrollTop], ['draft', 2, 4, 12]);
        assert.deepEqual([list.scrollTop, scroll.scrollTop], [115, 51]);
        ui.modal.close();
    }
});

test('a hidden list keeps its pending reveal across a language redraw', async t => {
    const { ui } = setup(t, [{ name: 'A' }, { name: 'B' }, { name: 'Z' }]);
    ui.mobileDetail = true;
    ui.form = draft(ui.items[2]);
    ui.draw(false, ui.form.id);
    await tick();
    ui.draw(true);
    await tick();
    const group = ui.panel.querySelector('.pmx-items');
    const selected = group.querySelector('.is-selected');
    group.isConnected = true;
    group.clientHeight = 100;
    group.getBoundingClientRect = () => ({ top: 0, bottom: 100 });
    selected.getBoundingClientRect = () => ({ top: 150, bottom: 210 });
    ui.returnToGallery();
    assert.equal(group.scrollTop, 110);
    group.scrollTop = 42;
    ui.resumeDraft();
    ui.returnToGallery();
    assert.equal(group.scrollTop, 42);
});

test('book export keeps both actions paused after every read error and announces the actual cause', async t => {
    const { ui, ctx } = setup(t, [{ world: 'Atlas' }]);
    ctx.characterCards = { import: assert.fail };
    ctx.getRequestHeaders = () => ({});
    let respond;
    replaceGlobal(t, 'fetch', async () => respond());
    ui.export();
    const pop = ui.modal.querySelector('.pmx-export');
    const check = pop.querySelectorAll('input').at(-1);
    const stats = pop.querySelectorAll('.pmx-muted').at(-1);
    const disabled = expected => {
        assert.equal(pop.button('download').disabled, expected);
        assert.equal(pop.button('toLibrary').disabled, expected);
    };
    for (const [response, message] of [
        [() => Response.json({ entries: Array(5001).fill({ content: 'a' }) }), 'bookEntryLimit'],
        [() => Response.json({ entries: [{}] }), 'badBook'],
        [() => { throw new TypeError('offline'); }, 'bookReadFailed'],
        [() => new Response(null, { status: 503 }), 'bookReadFailed'],
        [() => { throw new DOMException('expired', 'TimeoutError'); }, 'readTimeout'],
        [() => new Response(null, { status: 404 }), 'missingBook'],
    ]) {
        respond = response;
        check.checked = true;
        check.onchange();
        disabled(true);
        await tick();
        assert.equal(stats.textContent, message + ' retryBook');
        assert.equal(check.checked, true);
        disabled(true);
        check.checked = false;
        check.onchange();
        disabled(false);
    }
    respond = () => Response.json({ entries: Array(5000).fill({ content: 'a' }) });
    check.checked = true;
    check.onchange();
    await tick();
    disabled(false);
    assert.match(stats.textContent, /^5000 entries/);
    pop.close();
});

test('preview warns on inherited null fields and hidden name controls, and reflects the selected perspective', t => {
    const { ui } = setup(t);
    const source = extract({ name: '小\r\n舟', creatorcomment: 'Outer', tags: ['Outer'], data: {
        name: '小\r\n舟', creator_notes: null, tags: null, description: '{{char}} 守夜\r\n品茶', personality: '{{CHAR}} 守夜\n品茶',
    } });
    const body = selectText(source, true, true);
    ui.form = { ...draft(), source, extractedBody: body, user: { ...source.profile, body } };
    ui.updateEditor();
    const options = () => ui.panel.querySelector('.pmx-source');
    const controls = () => options().querySelectorAll('input');
    assert.equal(options().querySelector('.pmx-warning').textContent, 'legacyExtras');
    const identity = ui.panel.querySelector('.pmx-ident');
    const warning = identity.querySelector('.pmx-warning');
    assert.equal(warning.textContent, 'hiddenName');
    assert.equal(warning.hidden, false);
    assert.equal(ui.form.user.name, '小\r\n舟');
    const name = identity.querySelector('input');
    assert.equal(name.attrs['aria-invalid'], 'true');
    assert.equal(name.attrs['aria-describedby'], warning.id);
    name.typeText('小舟');
    assert.equal(warning.hidden, true);
    assert.equal(name.attrs['aria-invalid'], undefined);
    assert.equal(name.attrs['aria-describedby'], undefined);
    assert.equal(ui.form.user.name, '小舟');
    assert.equal(controls().length, 1);
    const swap = checked => {
        const input = controls().at(-1);
        input.checked = checked;
        input.onchange();
    };
    swap(false);
    assert.equal(controls().length, 2);
    assert.equal(ui.form.user.body, source.profile.body + '\n\n' + source.personality);
    swap(true);
    assert.equal(ui.form.user.body, '{{user}} 守夜\r\n品茶');
    assert.equal(ui.form.user.name, '小舟');
    assert.equal(ui.form.user.notes, 'Outer');
    assert.deepEqual(ui.form.user.tags, ['Outer']);
});

test('only names at risk on native character import get a filename notice', t => {
    const { ui, ctx, settings } = setup(t);
    ctx.characterCards = { import: assert.fail };
    for (const name of ['银杏', '银/杏', '银:杏', '银杏.', 'CON', '???', '图'.repeat(84), '图'.repeat(85), '图'.repeat(86)]) {
        settings.personas[ui.active] = name;
        ui.items = list();
        ui.form = draft(ui.items[0]);
        ui.export();
        const pop = ui.modal.querySelector('.pmx-export');
        const warning = pop.querySelector('.pmx-warning');
        assert.equal(warning?.textContent, name === '银杏' ? undefined : 'characterNameRisk');
        assert.equal(ui.form.user.name, name);
        pop.close();
    }
});

test('a pending save can finish without applying a persona in the next conversation', async t => {
    const { ui, settings, ctx } = setup(t, [{}, {}, {}]);
    ctx.characterId = 0;
    ctx.characters = [{ avatar: 'one.png' }, { avatar: 'two.png' }];
    ctx.chatMetadata = { persona: '0.png' };
    ctx.getCurrentChatId = () => 'same name';
    const applied = [];
    ctx.SlashCommandParser = { commands: {
        'persona-get': { callback: args => args.persona ?? ctx.chatMetadata.persona },
        'persona-update': { callback: args => {
            settings.persona_descriptions[args.persona].description = args.description;
            ctx.characterId = 1;
            ctx.chatMetadata = { persona: '2.png' };
            return args.persona;
        } },
        'persona-set': { callback: (_, id) => { applied.push(id); ctx.chatMetadata.persona = id; } },
    } };
    ui.form = draft(ui.items[1]);
    ui.form.user.body = 'saved';
    ui.change();
    ui.save(true);
    await tick();
    assert.equal(settings.persona_descriptions['1.png'].description, 'saved');
    assert.deepEqual(applied, []);
    assert.equal(ctx.chatMetadata.persona, '2.png');
    assert.equal(ui.dirty, false);
    assert.ok(ui.modal.open);
    assert.equal(ui.alert.textContent, 'staleAction');
});

test('new book bindings require a live target but unchanged books do not require a network read', async t => {
    const { ui, ctx } = setup(t, [{ world: 'Atlas' }]);
    const writes = [], urls = [];
    ctx.getRequestHeaders = () => ({});
    ctx.SlashCommandParser = { commands: {
        'persona-get': { callback: () => '0.png' },
        'persona-update': { callback: args => { writes.push(args); return args.persona; } },
    } };
    replaceGlobal(t, 'fetch', async url => { urls.push(url); return Response.json({ world_names: ['Atlas'] }); });
    ui.form.world = 'Sea';
    ui.change();
    ui.save(false);
    await tick();
    assert.deepEqual(writes, []);
    assert.equal(ui.alert.textContent, 'missingBook');
    assert.equal(ui.form.world, 'Sea');
    assert.equal(ui.form.base.world, 'Atlas');
    assert.equal(ui.dirty, true);
    ui.form.world = 'Atlas';
    ui.form.user.body = 'edit only';
    ui.save(false);
    await tick();
    assert.equal(writes[0].description, 'edit only');
    assert.deepEqual(urls, ['/api/settings/get']);
});

test('a saved embedded book locks perspective in both directions without locking personality', t => {
    const { ui } = setup(t);
    const source = { profile: { ...emptyProfile(), body: '{{char}}' }, personality: '{{user}}', format: 'V2' };
    const inputs = () => ui.panel.querySelector('.pmx-source').querySelectorAll('input');
    for (const swap of [false, true]) {
        const body = selectText(source, true, swap);
        ui.form = { ...draft(), source, swap, swapLocked: true, extractedBody: body, user: { ...source.profile, body } };
        ui.updateEditor();
        const [personality, perspective] = inputs();
        assert.ok(perspective.disabled);
        perspective.checked = !swap;
        perspective.onchange();
        assert.equal(ui.form.swap, swap);
        assert.equal(ui.form.user.body, body);
        assert.equal(perspective.checked, swap);
        assert.ok(!personality.disabled);
        personality.checked = false;
        personality.onchange();
        assert.equal(ui.form.user.body, selectText(source, false, swap));
        delete ui.form.swapLocked;
        ui.updateEditor();
        assert.ok(!inputs()[1].disabled);
    }
});

test('neither character picker can stack dialogs during a pending import', async t => {
    const { ui } = setup(t);
    ui.panel.querySelector('.pmx-from').click();
    ui.panel.querySelector('.pmx-from').click();
    await import('../dist/directory.js');
    await tick();
    const open = () => ui.modal.querySelectorAll('dialog[open]');
    assert.equal(open().length, 1);
    assert.ok(open()[0].matches('.pmx-directory'));
    open()[0].close();
    tools(ui);
    ui.modal.querySelector('.pmx-tools').button('fromLibrary').click();
    const editor = ui.popup('body', 'pmx-expanded');
    editor.showModal();
    await tick();
    assert.deepEqual(open(), [editor]);
});

test('the bound world button rechecks the active persona after draft confirmation', async t => {
    const { ui, ctx } = setup(t, [{ world: 'Atlas' }, { world: 'Sea' }]);
    let current = ui.active, opened = 0, proceed;
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => current } } };
    const book = new Control('button');
    book.id = 'persona_lore_button';
    book.onclick = () => opened++;
    document.body.append(book);
    ui.form.world = 'Sea';
    ui.updateEditor();
    const wrap = ui.panel.querySelector('.pmx-book');
    assert.ok(wrap.button('editBook').hidden);
    wrap.querySelector('select').value = 'Atlas';
    wrap.querySelector('select').onchange();
    wrap.dispatchEvent(new Event('change'));
    assert.ok(!wrap.button('editBook').hidden);
    ui.form.user.title = 'keep this';
    ui.change();
    ui.confirm = (_message, _label, action) => { proceed = action; };
    wrap.button('editBook').click();
    current = '1.png';
    proceed();
    await tick();
    assert.equal(opened, 0);
    assert.equal(ui.alert.textContent, 'staleAction');
    assert.equal(ui.active, '1.png');
    assert.equal(ui.form.user.title, 'keep this');
    assert.ok(ui.modal.open);
    assert.equal(ui.panel.button('editBook'), undefined);
    ui.form = draft(ui.items[1]);
    ui.dirty = false;
    ui.updateEditor();
    ui.panel.button('editBook').click();
    await tick();
    assert.equal(opened, 1);
    assert.ok(!ui.modal.open);
});

test('names shared by characters and groups are disambiguated without changing native navigation', t => {
    const { ui, ctx, settings, native } = setup(t);
    ctx.characters = [{ name: 'Jo', avatar: 'A.png' }, { name: 'Jo', avatar: 'B.png' }, { name: 'Sky', avatar: 'C.png' }];
    ctx.groups = [{ name: 'Jo', id: '981' }, { name: 'Jo', id: '982' }];
    settings.persona_descriptions[ui.active].connections = [
        ...ctx.characters.map(c => ({ type: 'character', id: c.avatar })), ...ctx.groups.map(g => ({ type: 'group', id: g.id })),
    ];
    const calls = [];
    for (const dataset of [{ chid: '0' }, { chid: '1' }, { chid: '2' }, { grid: '981' }, { grid: '982' }]) {
        native.push({ dataset, click: () => calls.push(dataset) });
    }
    ui.leave = (action, ready) => { assert.ok(ready()); action(); };
    actions(ui, ui.active);
    const controls = ui.modal.querySelector('.pmx-names').querySelectorAll('button');
    const labels = ['Jo · contactCharacter · A.png', 'Jo · contactCharacter · B.png', 'Sky',
        'Jo · contactGroup · 981', 'Jo · contactGroup · 982'];
    assert.deepEqual(controls.map(c => c.title), labels);
    assert.deepEqual(controls.map(c => c.attrs['aria-label']), labels);
    assert.deepEqual(controls.map(c => c.querySelector('span').textContent), labels);
    for (const c of controls) c.click();
    assert.deepEqual(calls, native.map(n => n.dataset));
});

test('missing links stay visible beside live buttons and a stale character index cannot navigate', t => {
    const { ui, ctx, settings, native } = setup(t);
    ctx.characters = [{ name: 'Jo', avatar: 'Jo.png' }];
    settings.persona_descriptions[ui.active].connections = [
        { type: 'character', id: 'Gone.png' }, { type: 'character', id: 'Jo.png' }, { type: 'group', id: '718' },
    ];
    native.push({ dataset: { chid: '0' }, click: assert.fail });
    actions(ui, ui.active);
    const list = ui.modal.querySelector('.pmx-names');
    assert.deepEqual(list.children.slice(1).map(n => n.title ?? n.textContent), [
        'contactMissing · contactCharacter · Gone.png', 'Jo', 'contactMissing · contactGroup · 718',
    ]);
    assert.equal(list.querySelectorAll('button').length, 1);
    ctx.characters[0].avatar = 'Other.png';
    list.button('Jo').click();
    assert.equal(ui.alert.textContent, 'staleAction');
    assert.ok(ui.modal.open);
});

test('a sole linked character or group takes priority over the default in temporary warnings', t => {
    const { ui, ctx, settings } = setup(t, [{}, {}]);
    ctx.characters = [{ name: 'Jo', avatar: 'Jo.png' }];
    ctx.groups = [{ name: 'Sky', id: '981' }];
    settings.default_persona = '1.png';
    for (const contact of [{ type: 'character', id: 'Jo.png' }, { type: 'group', id: '981' }]) {
        ctx.characterId = contact.type === 'character' ? 0 : null;
        ctx.groupId = contact.type === 'group' ? '981' : null;
        settings.persona_descriptions['0.png'].connections = [contact];
        for (const item of ui.items) {
            ui.active = item.id;
            ui.form = draft(item);
            actions(ui, ui.active);
            const menu = ui.modal.querySelector('dialog[open]');
            assert.equal(menu.querySelectorAll('.pmx-warning').some(node => node.textContent === 'temporary'), item.id === '1.png');
            menu.close();
        }
    }
});

test('a lock action carries its original menu state even if the current chat has changed', t => {
    const { ui, ctx } = setup(t);
    ctx.characters = [{ name: 'Jo', avatar: 'Jo.png' }];
    ctx.characterId = 0;
    ctx.getCurrentChatId = () => 'first chat';
    ctx.chatMetadata = { persona: ui.active };
    actions(ui, ui.active);
    ctx.chatMetadata = {};
    ctx.getCurrentChatId = () => 'second chat';
    let menu;
    ui.lock = (id, type, status) => { assert.equal(id, ui.active); assert.equal(type, 'chat'); menu = status; };
    ui.modal.button('unsetChat').click();
    assert.equal(menu?.flags.chat, true);
    assert.match(menu.targets.chat, /first chat/);
});

test('the menu warns about conflicting exclusive connections without changing restored records', t => {
    const { ui, ctx, settings } = setup(t, [{}, {}]);
    ctx.groups = [{ name: 'Sky', id: '981' }];
    for (const item of ui.items) settings.persona_descriptions[item.id].connections = [{ type: 'group', id: '981' }];
    const before = structuredClone(settings.persona_descriptions);
    for (const allow of [false, true]) {
        settings.persona_allow_multi_connections = allow;
        actions(ui, ui.active);
        const menu = ui.modal.querySelector('dialog[open]');
        assert.equal(menu.querySelectorAll('.pmx-warning').some(node => node.textContent === 'conflictingLinks'), !allow);
        menu.close();
    }
    assert.deepEqual(settings.persona_descriptions, before);
});

test('after a failed crop import Escape cancels only the next card read', async t => {
    const { ui, ctx } = setup(t, []);
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => '' } } };
    await ui.open();
    const workers = [];
    replaceGlobal(t, 'Worker', class {
        postMessage(job) { this.kind = job.kind; workers.push(this); }
        terminate() { this.done = true; }
    });
    t.after(() => ui.abort.abort());
    window.setTimeout = (fn, ms) => { if (ms === 320) fn(); return 0; };
    const hook = registerHooks({ resolve(path, context, next) {
        if (path.endsWith('/crop.js')) throw new Error('module unavailable');
        return next(path, context);
    } });
    try { await ui.openPhoto(new File(['photo'], 'first.png')); }
    finally { hook.deregister(); }
    assert.equal(ui.alert.textContent, 'module unavailable');
    assert.equal(ui.loading, false);
    assert.equal(ui.modal.querySelectorAll('.pmx-stop').length, 0);
    assert.ok(workers.every(worker => worker.done));
    ui.openCard(new File([new Uint8Array(70000)], 'second.png'));
    assert.equal(workers.at(-1).kind, 'open');
    assert.equal(ui.modal.querySelectorAll('.pmx-stop').length, 1);
    const escape = { key: 'Escape', target: ui.modal, stopPropagation() {}, preventDefault() { this.defaultPrevented = true; } };
    ui.modal.onkeydown(escape);
    assert.ok(escape.defaultPrevented);
    await tick();
    assert.ok(workers.every(worker => worker.done));
    assert.equal(ui.modal.querySelectorAll('.pmx-stop').length, 0);
    assert.equal(ui.loading, false);
    assert.ok(ui.modal.open);
});

test('reverting the saved portrait crop drops only image changes and restores export', async t => {
    await import('../dist/crop.js');
    const { ui, ctx } = setup(t);
    const saved = { key: 'ab'.repeat(16), format: 'png', width: 768, height: 512, scaled: false,
        crop: { x: 60, y: 60, size: 192 } };
    ctx.extensionSettings.personaManager.illustrations = { [ui.active]: saved };
    const png = new Blob(['frame'], { type: 'image/png' });
    t.mock.method(globalThis, 'fetch', async url => {
        assert.equal(url, '/user/images/Persona-Manager/' + saved.key + '.png');
        return new Response(png);
    });
    const jobs = [];
    let avatarChanged = false, reads = 0;
    replaceGlobal(t, 'Image', class {
        async decode() {
            this.naturalWidth = 192;
            this.naturalHeight = 288;
            if (this.src.startsWith('/')) reads++;
        }
        removeAttribute() {}
    });
    replaceGlobal(t, 'OffscreenCanvas', class {
        constructor(w, h) { this.data = new Uint8ClampedArray(w * h * 4); }
        getContext() { return this; }
        drawImage(image) { if (avatarChanged && image.src.startsWith('/')) this.data[this.data.length - 1] = 1; }
        getImageData() { return this; }
    });
    replaceGlobal(t, 'Worker', class {
        postMessage(job) {
            jobs.push(job.kind);
            this.onmessage({ data: { ...saved, png } });
        }
        terminate() {}
    });
    t.after(() => { ui.abort.abort(); ui.releasePhoto(); });
    const reframe = async (...keys) => {
        const work = ui.openPhoto();
        for (let i = 0; i < 100 && !ui.modal.querySelector('.pmx-crop'); ++i) await tick();
        const pop = ui.modal.querySelector('.pmx-crop');
        assert.ok(pop, ui.alert.textContent);
        const surface = pop.querySelector('.pmx-crop-surface');
        surface.querySelector('img').onload();
        for (const key of keys) surface.onkeydown({ key, preventDefault() {} });
        pop.button('cropUse').click();
        await work;
    };
    await reframe();
    await reframe('ArrowRight', 'ArrowLeft');
    assert.equal(ui.dirty, false);
    assert.equal(reads, 2);
    assert.deepEqual(jobs, ['prepare', 'crop', 'prepare', 'crop']);
    await reframe('ArrowRight');
    assert.ok(ui.dirty && ui.panel.querySelector('[data-export]').disabled);
    assert.equal(ui.form.art.crop.x, 61);
    ui.form.user.title = 'keep me';
    await reframe('ArrowLeft');
    assert.equal(ui.form.art, undefined);
    assert.equal(ui.form.photo, null);
    assert.equal(ui.form.user.title, 'keep me');
    assert.equal(ui.dirty, true);
    ui.form.user.title = '';
    ui.change();
    assert.equal(ui.dirty, false);
    assert.equal(ui.panel.querySelector('[data-export]').disabled, false);
    assert.equal(ui.panel.querySelector('[data-save]').disabled, true);
    assert.equal(reads, 3);
    assert.deepEqual(jobs.slice(4), ['prepare', 'crop', 'crop']);
    avatarChanged = true;
    ui.form = draft(ui.items[0]);
    await reframe();
    assert.equal(reads, 4);
    assert.deepEqual(ui.form.art.crop, saved.crop);
    assert.ok(ui.dirty && ui.form.photo);
    assert.equal(ui.panel.querySelector('[data-save]').disabled, false);
    ui.releasePhoto();
    ui.form = draft(ui.items[0]);
    avatarChanged = false;
    await reframe('ArrowRight');
    ui.form.avatarUnconfirmed = true;
    await reframe('ArrowLeft');
    assert.equal(reads, 4);
    assert.deepEqual(ui.form.art.crop, saved.crop);
    assert.ok(ui.dirty && ui.form.photo);
    assert.equal(ui.panel.querySelector('[data-save]').disabled, false);
    assert.equal(ui.panel.querySelector('[data-export]').disabled, true);
});

for (const stage of ['beforePopup', 'beforeRead', 'whileReading', 'otherAvatar', 'cancelledCrop']) {
    test('native avatar form reset during an overlapping share: ' + stage, async t => {
        const { words, ctx } = setup(t);
        const ui = new Library(words, () => {}, () => {});
        const form = document.createElement('form');
        form.id = 'form_upload_avatar';
        const replace = document.createElement('input'), upload = document.createElement('input');
        replace.id = 'avatar_upload_overwrite';
        replace.value = stage === 'otherAvatar' ? 'other.png' : '0.png';
        upload.id = 'avatar_upload_file';
        upload.files = [{}];
        form.append(replace, upload);
        document.body.append(form);
        ctx.SlashCommandParser = { commands: { 'persona-get': { callback: async () => '0.png' } } };
        let reads = 0, delivered = 0;
        ctx.characterCards = { import: async () => { delivered++; return ['ok']; } };
        ui.read = async () => {
            reads++;
            if (stage === 'whileReading') form.dispatchEvent(new Event('reset'));
            return { png: new Blob() };
        };
        await ui.open();
        if (stage === 'beforePopup') form.dispatchEvent(new Event('reset'));
        ui.export();
        if (stage === 'beforeRead' || stage === 'otherAvatar') form.dispatchEvent(new Event('reset'));
        ui.modal.querySelector('.pmx-export').button('toLibrary').click();
        await tick();
        const blocked = !['otherAvatar', 'cancelledCrop'].includes(stage);
        assert.equal(reads, blocked && stage !== 'whileReading' ? 0 : 1);
        assert.equal(delivered, blocked ? 0 : 1);
        if (blocked) {
            assert.equal(ui.alert.textContent, 'stalePortrait');
            ui.export();
            ui.modal.querySelector('.pmx-export').button('toLibrary').click();
            await tick();
            assert.equal(delivered, 1);
        }
        ui.abort.abort();
    });
}

function settingsHost(t) {
    const { ui, ctx, settings } = setup(t, [{ body: 'old' }]);
    const events = new EventEmitter();
    const written = [];
    let current = '0.png';
    ctx.eventSource = events;
    ctx.eventTypes = { SETTINGS_UPDATED: 'saved' };
    // The real host snapshots account storage per request. A stale request may finish at any time.
    const url = 'data:text/javascript,export const settings={get accountStorage(){return window.savedAccount}}';
    const hook = registerHooks({ resolve(path, context, next) {
        if (path === '/script.js') return { url, shortCircuit: true };
        return next(path, context);
    } });
    t.after(() => hook.deregister());
    const account = {};
    ctx.saveSettingsDebounced = t.mock.fn();
    ctx.accountStorage = {
        getItem: key => account[key] ?? null,
        setItem(key, value) { account[key] = value; ctx.saveSettingsDebounced(); },
        getState: () => ({ ...account }),
    };
    ctx.getRequestHeaders = () => ({});
    replaceGlobal(t, 'fetch', async url => {
        if (url !== '/api/settings/get') throw new Error('unexpected request: ' + url);
        return Response.json({settings:JSON.stringify({accountStorage:window.savedAccount})});
    });
    const ack = (snapshot = ctx.accountStorage.getState()) => {
        window.savedAccount = snapshot;
        events.emit('saved');
    };
    ctx.SlashCommandParser = { commands: {
        'persona-get': { callback: a => a.persona ?? current },
        'persona-set': { callback: (_, id) => { current = id; } },
        'persona-create': { callback(a) {
            written.push('create');
            settings.personas['new.png'] = a.name;
            settings.persona_descriptions['new.png'] = { description: a.description, title: a.title };
            return 'new.png';
        } },
        'persona-update': { callback(a) {
            written.push('update');
            settings.persona_descriptions[a.persona].description = a.description;
            return a.persona;
        } },
        'persona-duplicate': { callback(a) {
            written.push('copy');
            settings.personas['copy.png'] = settings.personas[a.persona];
            settings.persona_descriptions['copy.png'] = { ...settings.persona_descriptions[a.persona] };
            return 'copy.png';
        } },
    } };
    const create = () => {
        ui.form = draft();
        Object.assign(ui.form.user, { name: '雨', body: 'new body' });
        ui.change();
    };
    const guarded = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    return { ctx, ui, settings, events, written, create, guarded, ack };
}

// Deleting an avatar and persisting the resulting settings are separate host requests.
function removalHost(t) {
    const f = settingsHost(t);
    const { ctx, ui, settings, written } = f;
    const id = '1.png';
    settings.personas[id] = 'B';
    settings.persona_descriptions[id] = { description: 'second', lorebook: '' };
    ui.items = list();
    ui.form = draft(ui.items.find(item => item.id === id));
    ui.draw();
    const disk = { power_user: structuredClone(settings) };
    ctx.SlashCommandParser.commands['persona-delete'] = { callback({ persona, silent }) {
        assert.equal(silent, 'false');
        assert.equal(persona, id);
        written.push('delete');
        delete settings.personas[id];
        delete settings.persona_descriptions[id];
        return 'true';
    } };
    replaceGlobal(t, 'fetch', async url => {
        assert.equal(url, '/api/settings/get');
        return Response.json({ settings: JSON.stringify(disk) });
    });
    const commit = () => {
        disk.accountStorage = ctx.accountStorage.getState();
        disk.power_user = structuredClone(settings);
        f.ack(disk.accountStorage);
    };
    t.after(() => ui.abort.abort());
    return { ...f, id, disk, commit };
}

test('deletion protects the page and waits to redraw through debounce and a stale receipt', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const { ui, ctx, id, guarded, ack, commit, events, written } = removalHost(t);
    const previous = ctx.accountStorage.getState();
    ui.manage(id, 'remove'); await tick();
    t.mock.timers.tick(750);
    assert.ok(ui.loading && guarded());
    assert.equal(ui.alert.textContent, 'savingSettings');
    assert.equal(ui.form.id, id);
    assert.notDeepEqual(ctx.accountStorage.getState(), previous);
    ui.close();
    ui.manage(id, 'remove');
    ack(previous); await tick();
    assert.ok(ui.modal.open && ui.loading && guarded());
    commit(); await tick();
    assert.ok(!ui.loading && !guarded() && ui.alert.hidden);
    assert.equal(ui.form.id, '0.png');
    assert.equal(ui.items.some(i => i.id === id), false);
    assert.deepEqual(written, ['delete']);
    assert.equal(events.listenerCount('saved'), 0);
});

for (const mode of ['no write', 'old name', 'old description', 'no data', 'timeout']) {
    test('deletion retries only the settings write after ' + mode, async t => {
        t.mock.timers.enable({apis:['setTimeout']});
        const { ui, ctx, id, guarded, disk, ack, written, commit, events } = removalHost(t);
        ui.manage(id, 'remove'); await tick();
        const first = ctx.accountStorage.getState();
        if (mode === 'timeout') t.mock.timers.tick(10000);
        else {
            if (mode !== 'no write') disk.accountStorage = first;
            if (mode === 'old name') delete disk.power_user.persona_descriptions[id];
            if (mode === 'old description') delete disk.power_user.personas[id];
            if (mode === 'no data') delete disk.power_user;
            ack(first);
        }
        await tick();
        const retry = ui.modal.button('retrySettings');
        assert.ok(retry && guarded() && ui.loading);
        assert.equal(events.listenerCount('saved'), 0);
        retry.click(); await tick();
        assert.notDeepEqual(ctx.accountStorage.getState(), first);
        assert.ok(guarded());
        commit(); await tick();
        assert.ok(!ui.loading && !guarded() && !ui.dirty && ui.alert.hidden);
        assert.deepEqual(written, ['delete']);
        assert.equal(ui.form.id, '0.png');
        assert.equal(events.listenerCount('saved'), 0);
    });
}

for (const mode of ['skip', 'abort', 'recreated', 'different account']) {
    test('deletion retry releases its guard without touching another card: ' + mode, async t => {
        const { ui, ctx, settings, id, guarded, ack, written, events } = removalHost(t);
        ui.manage(id, 'remove'); await tick(); ack(); await tick();
        const pop = ui.modal.querySelector('dialog[open]');
        assert.ok(pop && guarded());
        const before = ctx.saveSettingsDebounced.mock.callCount();
        if (mode === 'skip') pop.button('cancel').click();
        if (mode === 'abort') ui.abort.abort();
        if (mode === 'recreated') {
            settings.personas[id] = 'replacement';
            settings.persona_descriptions[id] = {description:'new'};
            pop.button('retrySettings').click();
        }
        if (mode === 'different account') {
            ctx.accountStorage = { ...ctx.accountStorage };
            pop.button('retrySettings').click();
        }
        await tick();
        assert.ok(!guarded() && !ui.loading && !pop.open);
        assert.equal(events.listenerCount('saved'), 0);
        assert.equal(ctx.saveSettingsDebounced.mock.callCount(), before);
        assert.deepEqual(written, ['delete']);
        assert.equal(settings.personas[id], mode === 'recreated' ? 'replacement' : undefined);
        if (mode === 'skip') assert.equal(ui.alert.textContent, 'deleteUnconfirmed');
    });
}

test('deletion cancelled by the host does not mark or submit settings', async t => {
    const { ui, ctx, id, guarded } = removalHost(t);
    ctx.SlashCommandParser.commands['persona-delete'].callback = () => 'false';
    replaceGlobal(t, 'fetch', async () => Response.json(['0.png',id]));
    ui.manage(id, 'remove'); await tick();
    assert.equal(ui.form.id, id);
    assert.ok(!ui.loading && !guarded());
    assert.equal(ctx.saveSettingsDebounced.mock.callCount(), 0);
});

test('deletion is resubmitted only for a recognized older write, never by repeating avatar removal', async t => {
    const { watchSaves } = await import('../dist/saves.js');
    const { ui, ctx, id, settings, ack, commit, disk, written } = removalHost(t);
    const warnings = [];
    t.after(watchSaves(() => warnings.push('warn')));
    const older = { power_user: structuredClone(settings), accountStorage: ctx.accountStorage.getState() };
    ui.manage(id, 'remove'); await tick();
    commit(); await tick();
    const marker = ctx.accountStorage.getState();
    ack(older.accountStorage); await tick();
    assert.deepEqual(ctx.accountStorage.getState(), marker);
    Object.assign(disk, older);
    ack(older.accountStorage); await tick();
    assert.notDeepEqual(ctx.accountStorage.getState(), marker);
    commit(); await tick();
    assert.deepEqual(warnings, []);
    assert.equal(disk.power_user.personas[id], undefined);
    assert.deepEqual(written, ['delete']);
});

function uploadHost(t) {
    const host = settingsHost(t);
    const { ctx, ui, settings, create } = host;
    create();
    ctx.eventTypes.PERSONA_UPDATED = 'edited';
    const avatar = { pixel: 9, reads: 0, uploads: 0 };
    const photo = new Blob(['avatar'], { type: 'image/png' });
    Object.assign(ui.form, { photo, preview: URL.createObjectURL(photo) });
    const command = ctx.SlashCommandParser.commands['persona-create'], write = command.callback;
    command.callback = args => {
        const id = write(args);
        settings.persona_descriptions[id].lorebook = args.lorebook;
        if (args.avatar) avatar.uploads++;
        return id;
    };
    replaceGlobal(t, 'FileReader', class {
        readAsDataURL() { this.result = 'data:image/png;base64,YXZhdGFy'; this.onload(); }
    });
    replaceGlobal(t, 'Image', class {
        async decode() {
            this.naturalWidth = this.naturalHeight = 1;
            if (this.src.startsWith('blob:')) this.pixel = 9;
            else {
                avatar.reads++;
                if (avatar.pixel === null) throw Error('404');
                this.pixel = avatar.pixel;
            }
        }
        removeAttribute() {}
    });
    replaceGlobal(t, 'OffscreenCanvas', class {
        data = new Uint8ClampedArray(8);
        getContext() { return this; }
        drawImage(image, x, y, w, h, dx, dy) { this.data[dy * 4] = image.pixel; }
        getImageData() { return this; }
    });
    t.after(() => { ui.abort.abort(); ui.releasePhoto(); });
    return { ...host, avatar };
}

for (const issue of ['book removed', 'book replaced', 'avatar removed', 'avatar replaced', 'avatar during book read']) {
    test('a failed settings save rechecks the uploaded resources without recreating them: ' + issue, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { ui, ctx, avatar, guarded, ack, written, events } = uploadHost(t);
        const book = { name: 'Atlas', entries: [{ id: 7, content: 'original' }] };
        Object.assign(ui.form, { book, embed: true });
        const disk = new Map(), calls = [];
        let changeDuringRead = false;
        ctx.getRequestHeaders = () => ({});
        ctx.getWorldInfoNames = () => [...disk.keys()];
        ctx.updateWorldInfoList = t.mock.fn(async () => {});
        ctx.convertCharacterBook = incoming => ({ entries: { 7: incoming.entries[0] } });
        replaceGlobal(t, 'fetch', async (url, options) => {
            calls.push(url);
            const { name, data } = JSON.parse(options.body);
            if (url === '/api/settings/get') return Response.json({
                world_names: [...disk.keys()], settings: JSON.stringify({ accountStorage: window.savedAccount }),
            });
            if (url === '/api/worldinfo/get') {
                if (changeDuringRead) {
                    changeDuringRead = false;
                    avatar.pixel = 64;
                    events.emit('edited', ui.form.id);
                }
                return Response.json(disk.get(name) ?? { entries: {} });
            }
            assert.equal(url, '/api/worldinfo/edit');
            disk.set(name, data);
            return Response.json({ ok: true });
        });
        ui.save(false);
        await tick();
        assert.equal(ui.alert.textContent, 'savingSettings');
        t.mock.timers.tick(10001);
        await tick();
        const id = ui.form.id, name = ui.form.world, original = structuredClone(disk.get(name));
        assert.equal(ui.form.settingsPending.book.name, name);
        assert.equal(ui.form.photo, null);
        assert.equal(ui.form.preview, '');
        assert.ok(ui.dirty && guarded());
        assert.equal(avatar.reads, 1);
        // The proof follows this row across drafts without keeping an object URL alive.
        ui.select(ui.items[0]);
        ui.modal.button('leaveAnyway').click();
        ui.select(ui.items.find(item => item.id === id));
        assert.equal(ui.form.pendingWorld.name, name);
        if (issue === 'book removed') disk.delete(name);
        if (issue === 'book replaced') disk.get(name).entries[7].content = 'external';
        if (issue === 'avatar removed') avatar.pixel = null;
        if (issue === 'avatar replaced') avatar.pixel = 64;
        const requests = ctx.saveSettingsDebounced.mock.callCount();
        changeDuringRead = issue === 'avatar during book read';
        if (!changeDuringRead) ui.form.user.body = 'my next draft';
        const submitted = ui.form.user.body;
        ui.save(true);
        await tick();
        assert.equal(ui.alert.textContent, issue.startsWith('book') ? 'bookConflict' : 'avatarReview');
        assert.equal(ui.form.user.body, submitted);
        assert.equal(ui.form.id, id);
        assert.ok(ui.modal.open && ui.dirty && guarded() && ui.form.settingsPending);
        assert.equal(events.listenerCount('saved'), 0);
        assert.equal(ctx.saveSettingsDebounced.mock.callCount(), requests);
        assert.deepEqual(written, ['create']);
        if (issue === 'book replaced') assert.equal(disk.get(name).entries[7].content, 'external');
        if (issue === 'avatar replaced' || issue === 'avatar during book read') assert.equal(avatar.pixel, 64);
        disk.set(name, original);
        avatar.pixel = 9;
        ui.form.user.body = 'my next draft';
        const before = calls.length, reads = avatar.reads;
        ui.save(false);
        await tick();
        assert.deepEqual(calls.slice(before), ['/api/worldinfo/get']);
        assert.equal(avatar.reads, reads + 1);
        ack();
        await tick();
        assert.deepEqual(written, ['create', 'update']);
        assert.equal(calls.filter(url => url === '/api/worldinfo/edit').length, 1);
        assert.equal(ctx.updateWorldInfoList.mock.callCount(), 1);
        assert.equal(avatar.uploads, 1);
        assert.equal(ui.form.id, id);
        assert.equal(ui.form.world, name);
        assert.equal(ui.form.user.body, 'my next draft');
        assert.ok(!ui.dirty && !guarded() && !ui.form.settingsPending);
        assert.equal(events.listenerCount('edited'), 0);
    });
}

test('a second timeout keeps the avatar proof until explicit replacement or successful verification', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ui, avatar, ack, written, guarded, events } = uploadHost(t);
    for (let n = 0; n < 2; n++) {
        ui.save(false);
        await tick();
        t.mock.timers.tick(10001);
        await tick();
        assert.ok(ui.dirty && guarded() && ui.form.settingsPending?.avatar);
        assert.equal(events.listenerCount('edited'), 0);
    }
    avatar.pixel = 13;
    ui.save(false);
    await tick();
    assert.equal(ui.alert.textContent, 'avatarReview');
    assert.ok(ui.dirty && guarded());
    assert.deepEqual(written, ['create']);
    avatar.pixel = 9;
    ui.save(false);
    await tick();
    ack();
    await tick();
    assert.ok(!ui.dirty && !guarded());
    assert.equal(ui.form.settingsPending, undefined);
    assert.deepEqual(written, ['create']);
    assert.equal(avatar.uploads, 1);
});

test('an unreadable preview after settings confirmation cannot turn the same save into another creation', async t => {
    const { ui, events, ack, written } = uploadHost(t);
    ui.save(true);
    await tick();
    events.emit('edited', 'new.png');
    t.mock.method(URL, 'createObjectURL', () => { throw Error('preview allocation failed'); });
    ack();
    await tick();
    assert.equal(ui.alert.textContent, 'avatarReview');
    assert.equal(ui.form.id, 'new.png');
    assert.ok(!ui.dirty && ui.modal.open);
    assert.deepEqual(written, ['create']);
    assert.equal(events.listenerCount('edited'), 0);
});

for (const change of ['none', 'another id', 'same pixels', 'changed pixels', 'abort']) {
    test('a same-page edit while settings are pending rechecks only the affected avatar: ' + change, async t => {
        const { ui, avatar, events, written, guarded, ack } = uploadHost(t);
        const revoked = t.mock.method(URL, 'revokeObjectURL');
        ui.modal.onclose = () => { ui.abort.abort(); ui.releasePhoto(); };
        ui.save(true);
        await tick();
        assert.equal(avatar.reads, 1);
        assert.ok(ui.loading && guarded());
        if (change === 'changed pixels') avatar.pixel = 77;
        if (change === 'another id') events.emit('edited', '0.png');
        if (change === 'same pixels' || change === 'changed pixels') events.emit('edited', { avatarId: 'new.png' });
        if (change === 'abort') ui.modal.close();
        else ack();
        await tick();
        assert.equal(events.listenerCount('edited'), 0);
        assert.equal(events.listenerCount('saved'), 0);
        assert.ok(!ui.loading && !guarded());
        assert.equal(ui.modal.open, change === 'changed pixels');
        if (change === 'changed pixels') {
            assert.equal(ui.alert.textContent, 'avatarReview');
            assert.equal(avatar.pixel, 77);
            assert.equal(ui.form.id, 'new.png');
        }
        assert.deepEqual(written, ['create']);
        assert.equal(avatar.reads, { 'same pixels': 2, 'changed pixels': 3 }[change] ?? 1);
        const urls = revoked.mock.calls.map(c => c.arguments[0]);
        assert.equal(urls.length, change.endsWith('pixels') ? 2 : 1);
        assert.equal(new Set(urls).size, urls.length);
    });
}

test('save and use keeps the modal and unload protection until the host saves settings', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ui, events, create, written, guarded, ack } = settingsHost(t);
    create();
    assert.equal(guarded(), false);
    ui.save(true);
    assert.equal(guarded(), true);
    await tick();
    assert.equal(ui.modal.open, true);
    assert.equal(ui.loading, true);
    assert.equal(ui.alert.textContent, 'savingSettings');
    ui.save(true);
    assert.deepEqual(written, ['create']);
    assert.equal(events.listenerCount('saved'), 1);
    t.mock.timers.tick(999);
    events.emit('saved'); // a previous settings request finishing during debounce
    await tick();
    assert.equal(ui.modal.open, true);
    assert.equal(guarded(), true);
    t.mock.timers.tick(1);
    ack();
    await tick();
    assert.equal(ui.modal.open, false);
    assert.equal(ui.loading, false);
    assert.equal(guarded(), false);
    assert.equal(events.listenerCount('saved'), 0);
});

for (const action of ['create', 'copy', 'update']) {
    test('a delayed settings reply keeps one retryable persona after ' + action, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { ctx, ui, events, settings, written, create, guarded, ack } = settingsHost(t);
        if (action === 'copy') ui.manage('0.png', 'copy');
        else {
            if (action === 'create') create();
            else { ui.form.user.body = 'edited'; ui.change(); }
            ui.save(action === 'create');
        }
        await tick();
        const id = { create: 'new.png', copy: 'copy.png', update: '0.png' }[action];
        assert.equal(guarded(), true);
        assert.equal(events.listenerCount('saved'), 1);
        t.mock.timers.tick(10001);
        await tick();
        assert.equal(guarded(), true);
        assert.equal(events.listenerCount('saved'), 0);
        assert.equal(ui.modal.open, true);
        assert.equal(ui.alert.textContent, 'settingsPending');
        assert.equal(ui.form.id, id);
        assert.equal(ui.form.user.body, settings.persona_descriptions[id].description);
        ui.change();
        assert.equal(ui.dirty, true);
        assert.equal(ui.panel.querySelector('[data-save]').disabled, false);
        assert.equal(ui.panel.querySelector('[data-export]').disabled, true);
        const requests = ctx.saveSettingsDebounced.mock.callCount();
        ui.save(false);
        await tick();
        assert.equal(guarded(), true);
        assert.equal(ctx.saveSettingsDebounced.mock.callCount(), requests + 1);
        assert.deepEqual(written, [action]);
        t.mock.timers.tick(1000);
        ack();
        await tick();
        assert.equal(ui.loading, false);
        assert.equal(ui.dirty, false);
        assert.equal(ui.form.id, id);
        assert.equal(events.listenerCount('saved'), 0);
        assert.equal(guarded(), false);
    });
}

for (const photoBack of [false, true]) {
    test('retry an interrupted copy without a readable source, avatar restored: ' + photoBack, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { ui, ctx, events, written, guarded, ack } = settingsHost(t);
        const copy = ctx.SlashCommandParser.commands['persona-duplicate'];
        const register = copy.callback;
        copy.callback = async a => { register(a); throw new Error('offline'); };
        const checked = [];
        const disk = globalThis.fetch;
        replaceGlobal(t, 'fetch', async (url, options) => {
            if (url === '/api/settings/get') return disk(url, options);
            if (options.method !== 'HEAD') throw new Error('offline');
            checked.push(url);
            return new Response(null, { status: photoBack ? 200 : 404 });
        });
        ui.manage('0.png', 'copy');
        await tick();
        assert.deepEqual(checked, []);
        for (let n = 0; n < 2; n++) {
            t.mock.timers.tick(10001);
            await tick();
            assert.equal(ui.alert.textContent, 'settingsPending');
            assert.equal(ui.form.id, 'copy.png');
            assert.equal(ui.dirty, true);
            assert.equal(guarded(), true);
            ui.save(n === 1);
            await tick();
        }
        t.mock.timers.tick(1000);
        ack();
        await tick();
        assert.deepEqual(written, ['copy']);
        assert.equal(checked.length, photoBack ? 1 : 2);
        assert.ok(checked.every(url => url.endsWith('/copy.png')));
        assert.equal(ui.modal.open, !photoBack);
        if (!photoBack) {
            assert.equal(ui.alert.textContent, 'copyPending');
            assert.equal(ui.active, '0.png');
        }
        assert.equal(guarded(), false);
        assert.equal(events.listenerCount('saved'), 0);
    });
}

test('a finished save releases both listeners without touching a newer window', async t => {
    const { ui, guarded } = settingsHost(t);
    const listeners = () => getEventListeners(ui.abort.signal, 'abort').length;
    const start = listeners();
    for (let i = 0; i < 5; i++) {
        await ui.task(async () => assert.equal(guarded(), true), 'save');
        assert.equal(guarded(), false);
        assert.equal(listeners(), start);
    }
    const old = Promise.withResolvers();
    const previous = ui.task(() => old.promise, 'save');
    ui.abort.abort();
    assert.equal(guarded(), false);
    const next = new Library(ui.words, () => {}, () => {});
    const now = Promise.withResolvers();
    const current = next.task(() => now.promise, 'save');
    old.resolve();
    await previous;
    assert.equal(guarded(), true);
    now.resolve();
    await current;
    assert.equal(guarded(), false);
});

test('unmount during a settings wait releases the listener and unload guard', async t => {
    const { ui, events, create, guarded } = settingsHost(t);
    create();
    ui.save(false);
    await tick();
    assert.equal(guarded(), true);
    assert.equal(events.listenerCount('saved'), 1);
    ui.abort.abort();
    await tick();
    assert.equal(guarded(), false);
    assert.equal(events.listenerCount('saved'), 0);
    assert.equal(ui.loading, false);
});

test('invalid drafts do not leave behind settings listeners or unload prompts', async t => {
    const { ui, events, guarded, written } = settingsHost(t);
    ui.form.user.name = '';
    ui.save(true);
    await tick();
    assert.equal(guarded(), false);
    assert.equal(events.listenerCount('saved'), 0);
    assert.deepEqual(written, []);
});


test('a late previous success after debounce cannot confirm a failed write or its retry', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ui, ctx, written, guarded, ack, events } = settingsHost(t);
    ui.form.user.body = 'keep me';
    ui.change();
    ui.save(true);
    await tick();
    const first = ctx.accountStorage.getState();
    assert.equal(Object.keys(first).length, 1);
    assert.ok(!JSON.stringify(first).includes('keep me'));
    t.mock.timers.tick(5200);
    ack({});
    await tick();
    assert.ok(ui.loading && ui.modal.open && guarded());
    t.mock.timers.tick(4801);
    await tick();
    assert.equal(ui.form.settingsPending?.kind, 'settings');
    assert.ok(ui.dirty && ui.modal.open && guarded());
    ui.save(true);
    await tick();
    assert.notDeepEqual(ctx.accountStorage.getState(), first);
    assert.equal(Object.keys(ctx.accountStorage.getState()).length, 1);
    t.mock.timers.tick(2000);
    ack(first);
    await tick();
    assert.ok(ui.loading && ui.modal.open && guarded());
    ack();
    await tick();
    assert.deepEqual(written, ['update']);
    assert.ok(!ui.modal.open && !guarded());
    assert.equal(events.listenerCount('saved'), 0);
});

test('leaving a timed out save is explicit, retry follows the same record and never a reused ID', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ui, settings, guarded, ack } = settingsHost(t);
    settings.personas['b.png'] = 'B';
    settings.persona_descriptions['b.png'] = { description: 'other' };
    ui.form.user.body = 'submitted';
    ui.change();
    ui.save(false);
    await tick();
    t.mock.timers.tick(10001);
    await tick();
    const dialog = () => ui.modal.querySelector('dialog[open]');
    ui.close();
    assert.equal(dialog().attrs['aria-label'], 'leavePending');
    assert.equal(dialog().button('discardYes'), undefined);
    dialog().button('cancel').click();
    assert.equal(ui.form.user.body, 'submitted');
    assert.ok(ui.dirty && guarded());
    ui.select(ui.items[1]);
    dialog().button('leaveAnyway').click();
    assert.equal(ui.form.id, 'b.png');
    assert.ok(!ui.dirty && !guarded() && ui.alert.hidden);
    ui.select(ui.items[0]);
    assert.equal(ui.form.settingsPending?.kind, 'settings');
    assert.ok(ui.dirty && guarded());
    ui.select(ui.items[1]);
    dialog().button('leaveAnyway').click();
    const original = settings.persona_descriptions['0.png'];
    settings.persona_descriptions['0.png'] = { description: 'other person' };
    ui.select(list()[0]);
    assert.equal(ui.form.settingsPending, undefined);
    assert.ok(!ui.dirty && !guarded());
    ui.select(list()[1]);
    settings.persona_descriptions['0.png'] = original;
    ui.select(list()[0]);
    ui.save(false);
    await tick();
    ack();
    await tick();
    assert.ok(!ui.dirty && !guarded());
    ui.select(ui.items[1]);
    ui.select(ui.items[0]);
    assert.equal(ui.form.settingsPending, undefined);
    ui.form.user.body = 'never submitted';
    ui.change();
    ui.select(ui.items[1]);
    dialog().button('discardYes').click();
    assert.equal(original.description, 'submitted');
});

for (const field of ['description', 'notes', 'tags', 'title']) {
    test('changes while waiting for settings are checked only on edited fields: ' + field, async t => {
        const { ui, ctx, settings, ack } = settingsHost(t);
        ui.form.user.body = 'my body';
        ui.form.user.notes = 'my notes';
        ui.form.user.tags = ['my tag'];
        ui.change();
        ui.save(false);
        await tick();
        const native = settings.persona_descriptions['0.png'];
        const extras = ctx.extensionSettings.personaManager.cardInfo['0.png'];
        const entry = field === 'description' || field === 'title' ? native : extras;
        entry[field] = field === 'tags' ? ['another'] : 'another';
        ack();
        await tick();
        assert.equal(ui.form.user.body, 'my body');
        assert.equal(ui.form.user.notes, 'my notes');
        assert.deepEqual(ui.form.user.tags, ['my tag']);
        assert.equal(ui.dirty, field !== 'title');
        if (field === 'title') assert.equal(ui.form.user.title, 'another');
        else {
            assert.equal(ui.alert.textContent, 'conflict');
            assert.ok(ui.modal.open);
            ui.save(false);
            await tick();
            assert.equal(ui.alert.textContent, 'conflict');
        }
        assert.deepEqual(entry[field], field === 'tags' ? ['another'] : 'another');
    });
}

for (const success of [false, true]) {
    test('a failed switch still waits for the submitted data, acknowledged: ' + success, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { ui, ctx, create, events, ack, guarded } = settingsHost(t);
        ctx.SlashCommandParser.commands['persona-set'].callback = () => { throw new Error('staleAction'); };
        create();
        ui.save(true);
        await tick();
        assert.equal(events.listenerCount('saved'), 1);
        assert.ok(ui.loading && ui.modal.open && guarded());
        if (success) ack();
        else t.mock.timers.tick(10001);
        await tick();
        assert.equal(ui.alert.textContent, success ? 'staleAction' : 'settingsPending');
        assert.equal(ui.form.id, 'new.png');
        assert.equal(ui.dirty, !success);
        assert.equal(guarded(), !success);
        assert.equal(events.listenerCount('saved'), 0);
        ui.abort.abort();
        assert.ok(!guarded());
    });
}

test('the editor checks the displayed record when the gallery has already refreshed', async t => {
    const { ui, ctx, settings } = setup(t, [{}, { name: 'displayed' }]);
    let switches = 0;
    ctx.SlashCommandParser = { commands: {
        'persona-get': { callback: a => a.persona ?? '0.png' },
        'persona-set': { callback: () => { switches++; } },
    } };
    ui.select(ui.items[1]);
    ui.form.user.body = 'editing';
    ui.change();
    settings.personas['1.png'] = 'renamed';
    ui.refreshSaved();
    ui.form.user.body = '';
    ui.change();
    assert.equal(ui.dirty, false);
    assert.equal(ui.form.user.name, 'displayed');
    ui.panel.querySelector('[data-use]').click();
    await tick();
    assert.equal(switches, 0);
    assert.equal(ui.alert.textContent, 'stalePersona');
    assert.equal(ui.form.user.name, 'renamed');
});

test('body Enter shortcuts stay inside the open manager when the focused control disappears', async t => {
    const { words, ctx } = setup(t);
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => '0.png' } } };
    const ui = new Library(words, () => {}, () => {});
    await ui.open();
    const [handle] = getEventListeners(window, 'keydown');
    const key = (target, value, mods) => {
        let stopped = false;
        handle({ target, key: value, ...mods, stopPropagation() { stopped = true; } });
        return stopped;
    };
    for (const mods of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
        assert.ok(key(document.body, 'Enter', mods));
        assert.ok(!key(ui.modal, 'Enter', mods));
    }
    assert.ok(!key(document.body, 'x', {}));
    ui.modal.close();
    assert.ok(!key(document.body, 'Enter', { ctrlKey: true }));
    assert.equal(getEventListeners(window, 'keydown').length, 0);
});

for (const field of ['description', 'notes', 'title']) {
    test('retry includes fields still awaiting confirmation: ' + field, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { ui, ctx, settings, guarded, ack } = settingsHost(t);
        ui.form.user.body = 'submitted';
        ui.form.user.notes = 'submitted notes';
        ui.change();
        ui.save(false);
        await tick();
        t.mock.timers.tick(10001);
        await tick();
        ui.save(true);
        await tick();
        const row = field === 'notes' ? ctx.extensionSettings.personaManager.cardInfo['0.png'] : settings.persona_descriptions['0.png'];
        row[field] = 'another writer';
        ack();
        await tick();
        assert.equal(ui.modal.open, field !== 'title');
        assert.equal(guarded(), field !== 'title');
        assert.equal(row[field], 'another writer');
        if (field !== 'title') {
            assert.equal(ui.alert.textContent, 'conflict');
            assert.equal(ui.form.user.body, 'submitted');
            assert.equal(ui.form.user.notes, 'submitted notes');
            assert.ok(ui.dirty);
        }
        ui.abort.abort();
    });
}

test('the last active-persona lookup cannot consume a concurrent change as the saved draft', async t => {
    const { ui, ctx, settings, ack } = settingsHost(t);
    ui.form.user.body = 'local';
    ui.change();
    ui.save(false);
    await tick();
    const lookup = Promise.withResolvers();
    ctx.SlashCommandParser.commands['persona-get'].callback = () => lookup.promise;
    ack();
    await tick();
    assert.ok(ui.loading);
    settings.persona_descriptions['0.png'].description = 'later';
    lookup.resolve('0.png');
    await tick();
    assert.equal(ui.alert.textContent, 'conflict');
    assert.equal(ui.form.user.body, 'local');
    assert.ok(ui.dirty);
    assert.equal(settings.persona_descriptions['0.png'].description, 'later');
});

test('language redraw preserves independent selections and scroll positions of body and creator notes', async t => {
    const { ui, words, ctx } = setup(t);
    ctx.getCurrentLocale = () => 'en';
    words.choose = async value => { words.current = value; return true; };
    ui.form.notesOpen = true;
    Object.assign(ui.form.user, { body: 'body draft', notes: 'note draft' });
    ui.change();
    ui.draw();
    const states = [['pmx-description', 1, 5, 'forward', 87], ['pmx-notes-text', 2, 8, 'backward', 51]];
    for (const [id, start, end, direction, top] of states) {
        const field = ui.panel.querySelector('#' + id);
        field.setSelectionRange(start, end, direction);
        field.scrollTop = top;
    }
    await ui.chooseLanguage('zh-cn');
    assert.ok(ui.dirty);
    assert.equal(ui.language, 'zh-cn');
    for (const state of states) {
        const field = ui.panel.querySelector('#' + state[0]);
        assert.deepEqual([field.id, field.selectionStart, field.selectionEnd, field.selectionDirection, field.scrollTop], state);
    }
});

test('a late native copy refreshes the displayed tags without disturbing a later draft', async t => {
    const { ctx, settings, words } = setup(t, [{ name: 'A' }, { name: 'A' }]);
    const events = ctx.eventSource = new EventEmitter();
    ctx.eventTypes = { PERSONA_CREATED: 'added' };
    ctx.SlashCommandParser = { commands: { 'persona-get': { callback: () => '0.png' } } };
    ctx.saveSettingsDebounced = () => {};
    const ui = new Library(words, () => {}, () => {});
    await ui.open();
    ui.select(ui.items[1]);
    ui.form.notesOpen = true;
    ui.draw();
    ui.modal.focus();
    const id = '1.png';
    const info = ctx.extensionSettings.personaManager.cardInfo = { [id]: { notes: 'new', tags: ['inherited'] } };
    const announce = () => events.emit('added', { avatarId: id, duplicatedFromAvatarId: '0.png' });
    announce();
    assert.deepEqual(ui.form.user.tags, ['inherited']);
    assert.equal(ui.form.user.notes, 'new');
    assert.equal(ui.form.notesOpen, true);
    assert.equal(ui.panel.querySelector('#pmx-notes-text').value, 'new');
    const editor = ui.panel.querySelector('#pmx-description');
    ui.form.user.body = 'still typing';
    ui.change();
    info[id].tags = ['later'];
    announce();
    assert.equal(ui.form.user.body, 'still typing');
    assert.equal(ui.panel.querySelector('#pmx-description'), editor);
    ui.form.user.body = '';
    ui.change();
    settings.persona_descriptions[id] = { description: 'replacement' };
    announce();
    assert.equal(ui.panel.querySelector('#pmx-description'), editor);
    ui.modal.close();
    assert.equal(events.listenerCount('added'), 0);
});

for (const use of [false, true]) {
    test('a transient same-field write cannot confirm a different request, use=' + use, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { ui, ctx, events, settings, guarded, ack, written } = settingsHost(t);
        Object.assign(ctx.eventTypes, { PERSONA_UPDATED: 'edited', PERSONA_RENAMED: 'renamed' });
        ui.form.user.body = 'private draft';
        ui.change();
        ui.save(use);
        await tick();
        const first = ctx.accountStorage.getState();
        const detail = settings.persona_descriptions['0.png'];
        events.emit('edited', 'other.png');
        assert.deepEqual(ctx.accountStorage.getState(), first);
        detail.title = 'independent';
        events.emit('edited', '0.png');
        detail.description = 'old';
        events.emit('edited', '0.png');
        const old = ctx.accountStorage.getState();
        t.mock.timers.tick(1250);
        detail.description = 'private draft';
        events.emit('edited', '0.png');
        const latest = ctx.accountStorage.getState();
        assert.notDeepEqual(latest, old);
        assert.equal(Object.keys(latest).length, 1);
        assert.ok(!JSON.stringify(latest).includes('private draft'));
        ack(old);
        await tick();
        assert.ok(ui.modal.open && ui.loading && guarded());
        t.mock.timers.tick(10001);
        await tick();
        assert.ok(ui.dirty && ui.modal.open && guarded());
        assert.equal(ui.form.user.body, 'private draft');
        assert.equal(ui.form.user.title, 'independent');
        assert.equal(ui.alert.textContent, 'settingsPending');
        for (const key of ['saved', 'renamed', 'edited']) assert.equal(events.listenerCount(key), 0);
        ui.save(use);
        await tick();
        ack(latest);
        await tick();
        assert.ok(ui.loading && guarded());
        ack();
        await tick();
        assert.ok(!ui.loading && !ui.dirty && !guarded());
        assert.equal(ui.modal.open, !use);
        assert.deepEqual(written, ['update']);
        for (const key of ['saved', 'renamed', 'edited']) assert.equal(events.listenerCount(key), 0);
    });
}

test('a rename alone can invalidate the pending receipt before the updated event', async t => {
    const { ui, ctx, events, settings, guarded, ack } = settingsHost(t);
    Object.assign(ctx.eventTypes, { PERSONA_UPDATED: 'edited', PERSONA_RENAMED: 'renamed' });
    ctx.SlashCommandParser.commands['persona-update'].callback = a => {
        settings.personas[a.persona] = a.name;
        return a.persona;
    };
    ui.form.user.name = 'Rain';
    ui.change();
    ui.save(false);
    await tick();
    const rename = name => {
        settings.personas['0.png'] = name;
        events.emit('renamed', { avatarId: '0.png', newName: name });
    };
    rename('Wind');
    const old = ctx.accountStorage.getState();
    rename('Rain');
    ack(old);
    await tick();
    assert.ok(ui.modal.open && ui.loading && guarded());
    ack();
    await tick();
    assert.equal(ui.form.user.name, 'Rain');
    assert.ok(!ui.loading && !ui.dirty && !guarded());
    assert.equal(events.listenerCount('renamed'), 0);
});

for (const field of ['name', 'description', 'lorebook', 'position', 'depth', 'role', 'title']) {
    test('save and use merges notes but reviews changed prompt data before switching: ' + field, async t => {
        const { ui, ctx, settings, ack, guarded } = settingsHost(t);
        const id = '1.png';
        settings.personas[id] = 'Cloud';
        const d = settings.persona_descriptions[id] = { description: 'day', position: 0, role: 0, depth: 2 };
        ui.form = draft(list().find(row => row.id === id));
        ui.form.user.notes = 'my notes';
        ui.change();
        const set = t.mock.method(ctx.SlashCommandParser.commands['persona-set'], 'callback');
        if (field === 'name') settings.personas[id] = 'River';
        else d[field] = {description:'evening', lorebook:'Garden', position:4, depth:8, role:1, title:'independent'}[field];
        ui.save(true);
        await tick();
        const review = field !== 'title';
        assert.equal(set.mock.callCount(), review ? 0 : 1);
        assert.equal(ctx.extensionSettings.personaManager.cardInfo[id].notes, 'my notes');
        assert.ok(ui.loading && guarded());
        ack();
        await tick();
        assert.ok(!ui.loading && !ui.dirty && !guarded());
        assert.equal(ui.modal.open, review);
        if (!review) return;
        assert.equal(ui.alert.textContent, 'reviewChanges');
        assert.equal(ui.active, '0.png');
        assert.deepEqual(ui.form.user, list().find(row => row.id === id).user);
        assert.equal(ui.form.world, d.lorebook ?? '');
        ui.switchTo(ui.form.base);
        await tick();
        assert.equal(set.mock.callCount(), 1);
        assert.equal(ui.modal.open, false);
    });
}

test('clean activation rechecks the displayed profile after the last target lookup', async t => {
    const { ui, ctx, settings } = settingsHost(t);
    settings.personas['1.png'] = 'Cloud';
    const detail = settings.persona_descriptions['1.png'] = { description: 'day' };
    const commands = ctx.SlashCommandParser.commands;
    const set = t.mock.method(commands['persona-set'], 'callback');
    commands['persona-get'].callback = args => {
        if (args.persona) detail.description = 'night';
        return args.persona ?? '0.png';
    };
    ui.form = draft(list()[1]);
    ui.switchTo(ui.form.base);
    await tick();
    assert.equal(set.mock.callCount(), 0);
    assert.equal(ui.form.user.body, 'night');
    assert.equal(ui.alert.textContent, 'stalePersona');
    assert.ok(ui.modal.open && !ui.loading);
});

test('two identical notifications after a slow avatar upload cannot confirm an older body', async t => {
    const { ctx, events, settings, ui, guarded, ack } = settingsHost(t);
    ctx.eventTypes.PERSONA_UPDATED = 'edited';
    ui.form.user.body = 'final';
    ui.change();
    ui.save(true);
    await tick();
    const detail = settings.persona_descriptions['0.png'];
    detail.description = 'temporary while uploading';
    const request = ctx.accountStorage.getState();
    detail.description = 'final';
    events.emit('edited', '0.png');
    events.emit('edited', '0.png');
    ack(request);
    await tick();
    assert.ok(ui.loading && ui.modal.open && guarded());
    ack();
    await tick();
    assert.ok(!ui.loading && !ui.modal.open && !guarded());
    assert.equal(events.listenerCount('edited'), 0);
});

for (const revisit of [false, true]) {
    test('gallery uses the displayed version after undoing a draft, revisit=' + revisit, async t => {
        const prefix = 'a'.repeat(230);
        const { ui, ctx, settings } = setup(t, [{}, { name: 'Cloud', body: prefix + 'old' }]);
        let active = '0.png', switches = 0;
        ctx.SlashCommandParser = { commands: {
            'persona-get': { callback: a => a.persona ?? active },
            'persona-set': { callback: (_, id) => { switches++; active = id; } },
        } };
        ui.select(ui.items[1]);
        ui.form.user.notes = 'draft';
        ui.change();
        settings.persona_descriptions['1.png'].description = prefix + 'new';
        ui.refreshSaved();
        delete ui.form.user.notes;
        ui.change();
        assert.equal(ui.dirty, false);
        assert.equal(ui.form.user.body, prefix + 'old');
        const cell = () => ui.panel.querySelectorAll('.pmx-tile')[1];
        if (revisit) cell().querySelector('.pmx-tile-body').click();
        else cell().querySelector('.pmx-switch').click();
        await tick();
        assert.equal(switches, 0);
        assert.equal(ui.alert.textContent, 'stalePersona');
        assert.equal(ui.form.user.body, prefix + 'new');
        assert.ok(ui.modal.open);
        cell().querySelector('.pmx-switch').click();
        await tick();
        assert.equal(switches, 1);
        assert.equal(active, '1.png');
        assert.ok(!ui.modal.open);
    });
}

test('list bypasses a potentially stale thumbnail only for the overwritten avatar, with no duplicate fallback', async t => {
    const { ui } = setup(t, [{ name: 'A' }, { name: 'B' }]);
    const { noteAvatarOverwrite, portrait } = await import('../dist/host.js');
    noteAvatarOverwrite('0.png');
    ui.grid = false;
    ui.draw();
    const [first, second] = ui.panel.querySelectorAll('.pmx-cover').map(node => node.querySelector('img'));
    assert.equal(first.src, portrait('0.png'));
    assert.match(second.src, /^\/thumbnail\?type=persona&file=1\.png$/);
    first.onerror();
    assert.equal(first.hidden, true);
    second.onerror();
    assert.equal(second.src, portrait('1.png'));
    second.onerror();
    assert.equal(second.hidden, true);
});

// 真实 /api/settings/save 报写入错误时也可能返回 200，前端仍照常发 SETTINGS_UPDATED。
for (const kind of ['read-only', 'malformed', 'get failed', 'wrong account key', 'no headers']) {
    test('save and use keeps the draft if the disk cannot confirm it: ' + kind, async t => {
        const { ctx, ui, ack, guarded, written } = settingsHost(t);
        let fault = kind;
        const headers = ctx.getRequestHeaders;
        if (kind === 'no headers') delete ctx.getRequestHeaders;
        replaceGlobal(t, 'fetch', async (url, req) => {
            assert.equal(url, '/api/settings/get');
            assert.equal(req.method, 'POST');
            assert.equal(req.cache, 'no-store');
            assert.equal(req.mode, 'same-origin');
            assert.equal(req.redirect, 'error');
            if (fault === 'get failed') return new Response(null, {status:503});
            if (fault === 'malformed') return Response.json({settings:'not-json'});
            const accountStorage = fault ? {} : window.savedAccount;
            return Response.json({settings:JSON.stringify({accountStorage,
                ...(fault === 'wrong account key' ? {fake:window.savedAccount} : {})})});
        });
        ui.form.user.body = 'keep me';
        ui.change(); ui.save(true); await tick(); ack(); await tick();
        assert.ok(ui.modal.open && ui.dirty && guarded());
        assert.equal(ui.form.user.body, 'keep me');
        assert.equal(ui.alert.textContent, 'settingsPending');
        assert.equal(ui.panel.querySelector('[data-save]').disabled, false);
        ctx.getRequestHeaders = headers;
        fault = '';
        ui.save(true); await tick(); ack(); await tick();
        assert.deepEqual(written, ['update']);
        assert.ok(!ui.modal.open && !ui.dirty && !guarded());
    });
}

test('an older read-back cannot release the newer submission or its page guard', async t => {
    const { ctx, ui, ack, events, guarded } = settingsHost(t);
    const gate = Promise.withResolvers();
    let first;
    ctx.eventTypes.PERSONA_UPDATED = 'edit';
    replaceGlobal(t,'fetch',async (_,options) => {
        if (!first) { first = options.signal; await gate.promise; }
        return Response.json({settings:JSON.stringify({accountStorage:window.savedAccount})});
    });
    ui.form.user.body = 'same again';
    ui.change(); ui.save(true); await tick();
    const prior = ctx.accountStorage.getState();
    ack(); await tick();
    assert.ok(first && !first.aborted);
    events.emit('edit', {avatarId:'0.png'});
    assert.notDeepEqual(ctx.accountStorage.getState(),prior);
    assert.equal(first.aborted, true);
    gate.resolve(); await tick();
    assert.ok(ui.loading && ui.modal.open && guarded());
    ack(); await tick();
    assert.ok(!ui.modal.open && !guarded());
});

test('if unrelated account activity postponed dispatch, allow one bounded extension of the confirmation wait', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {ctx, ui, guarded, ack} = settingsHost(t);
    ui.form.user.body = 'revised';
    ui.change(); ui.save(false); await tick();
    ctx.accountStorage.setItem('unrelated', '1');
    t.mock.timers.tick(10001); await tick();
    assert.ok(ui.loading && guarded());
    t.mock.timers.tick(1300); ack(); await tick();
    assert.ok(!ui.loading && !ui.dirty && !guarded());
    ui.form.user.body = 'revised again';
    ui.change(); ui.save(false); await tick();
    ctx.accountStorage.setItem('unrelated', '2');
    t.mock.timers.tick(10001); await tick();
    ctx.accountStorage.setItem('unrelated', '3');
    t.mock.timers.tick(10001); await tick();
    assert.ok(!ui.loading && ui.dirty && guarded());
    assert.equal(ui.alert.textContent, 'settingsPending');
});


for (const mode of ['commit-late','commit-early','reply-late','outsider','superseded','unmounted','repeat','second-window','unreadable']) {
    test('verify and bound out-of-order settings saves: ' + mode, async t => {
        const { watchSaves } = await import('../dist/saves.js');
        const { ctx, ui, events, guarded, ack } = settingsHost(t);
        const warnings = [];
        const dispose = watchSaves(() => warnings.push('review'));
        t.after(dispose);
        const before = ctx.accountStorage.getState();
        const gate = Promise.withResolvers();
        let disk, reads = 0;
        replaceGlobal(t, 'fetch', async (url, req) => {
            assert.equal(url,'/api/settings/get');
            assert.equal(req.method,'POST');
            reads++;
            if (reads === 2 && mode === 'unreadable') return new Response(null,{status:503});
            if (reads === 2 && ['superseded','unmounted'].includes(mode)) await gate.promise;
            return Response.json({settings:JSON.stringify({accountStorage:disk})});
        });
        ui.form.user.body = 'most recent';
        ui.change(); ui.save(false); await tick();
        const newest = ctx.accountStorage.getState();
        if (mode === 'commit-early') {
            disk = before;
            ack(before); await tick();
            assert.equal(reads,0);
        } else disk = newest;
        ack(newest); await tick();
        if (mode !== 'commit-early') {
            assert.ok(!ui.dirty && !guarded());
            assert.equal(events.listenerCount('saved'),1);
            if (mode === 'second-window') {
                window.SillyTavern.getContext = () => ({ ...ctx, accountStorage: { ...ctx.accountStorage } });
            }
            if (mode !== 'reply-late') disk = mode === 'outsider' ? { ...before, foreign:'other user' } : before;
            ack(before); await tick();
        } else assert.ok(ui.loading && guarded());
        if (mode === 'unmounted') { dispose(); gate.resolve(); await tick(); }
        if (mode === 'superseded') {
            ui.form.user.body = 'later still'; ui.change(); ui.save(false); await tick();
            disk = ctx.accountStorage.getState();
            gate.resolve(); await tick();
            ack(); await tick();
        }
        const attempted = ['commit-early','commit-late','repeat'].includes(mode);
        assert.equal(ctx.saveSettingsDebounced.mock.callCount(), (mode==='superseded'||attempted) ? 2 : 1);
        if (attempted) {
            assert.notDeepEqual(ctx.accountStorage.getState(), newest);
            disk = ctx.accountStorage.getState();
            ack(); await tick();
            assert.ok(!guarded() && !ui.loading && !ui.dirty);
            if (mode === 'repeat') { disk = newest; ack(newest); await tick(); }
            assert.equal(ctx.saveSettingsDebounced.mock.callCount(), 2);
        }
        assert.equal(warnings.length, ['repeat','outsider','unreadable'].includes(mode) ? 1 : 0);
        assert.equal(ui.form.user.body, mode==='superseded'?'later still':'most recent');
        dispose();
        assert.equal(events.listenerCount('saved'),0);
    });
}

for (const mode of ['confirm','replace','edit','cancel']) {
    test('a recovered identity is held for review before sharing: ' + mode, async t => {
        const {ui,ctx,settings} = setup(t, [{ body:'old <script>note</script>' }]);
        const id='0.png', prefs=ctx.extensionSettings.personaManager;
        prefs.restoreReview = { [id]:true };
        prefs.unlinked = { [id]:[{ cardInfo:{ notes:'private',tags:['retired'] } }] };
        ctx.saveSettingsDebounced=t.mock.fn();
        ui.items = list(); ui.form=draft(ui.items[0]); ui.draw();
        ui.export();
        assert.equal(ui.alert.textContent,'restoreConflict');
        assert.equal(ui.modal.querySelector('dialog[open]'),null);
        ui.panel.button('reviewRestore').click();
        const dialog=ui.modal.querySelector('dialog[open]');
        assert.ok(dialog);
        assert.equal(dialog.querySelector('script'),null);
        assert.equal(dialog.querySelector('.pmx-read').textContent,'old <script>note</script>');
        if (mode==='replace') settings.persona_descriptions[id]={...settings.persona_descriptions[id]};
        if (mode==='edit') settings.persona_descriptions[id].description='different';
        dialog.button(mode==='cancel'?'cancel':'restoreReviewed').click();
        await tick();
        assert.equal(!!prefs.restoreReview?.[id],mode!=='confirm');
        assert.equal(prefs.unlinked[id][0].cardInfo.notes,'private');
        assert.equal(ui.form.user.notes,undefined);
        assert.equal(ctx.saveSettingsDebounced.mock.callCount(),mode==='confirm'?1:0);
        if (mode==='confirm') {
            assert.equal(ui.panel.button('reviewRestore'),undefined);
            assert.equal(ui.alert.textContent,'restoreReviewedDone');
        }
    });
}

for (const mode of ['rollback', 'late-ack', 'older-again', 'different-tab', 'unstable', 'after-success']) {
    test('a save notification crossing a disk read never confirms an obsolete snapshot: ' + mode, async t => {
        const { watchSaves } = await import('../dist/saves.js');
        const { ctx, ui, ack, guarded } = settingsHost(t);
        const warnings = [];
        t.after(watchSaves(() => warnings.push('review')));
        const before = ctx.accountStorage.getState(), first = Promise.withResolvers(), next = Promise.withResolvers();
        const after = mode === 'after-success';
        let disk, reads = 0;
        replaceGlobal(t, 'fetch', async () => {
            const accountStorage = disk;
            const index = ++reads - Number(after);
            if (index === 1) await first.promise;
            if (mode === 'unstable' && index === 2) await next.promise;
            return Response.json({ settings: JSON.stringify({ accountStorage }) });
        });
        ui.form.user.body = 'latest text';
        ui.change(); ui.save(false); await tick();
        const latest = disk = ctx.accountStorage.getState();
        ack(); await tick();
        if (after) {
            assert.ok(!ui.dirty && !guarded());
            ack(before); await tick();
        }
        assert.equal(reads, 1 + Number(after));
        if (mode === 'different-tab') disk = { ...before, 'persona-manager.save': 'stranger' };
        else if (mode !== 'late-ack') disk = before;
        ack(mode === 'different-tab' ? disk : before); await tick();
        first.resolve(); await tick();
        if (mode === 'unstable') {
            ack(before); await tick();
            next.resolve(); await tick();
        }
        if (mode === 'older-again') {
            disk = latest;
            ack(latest); await tick();
        }
        const stop = mode === 'different-tab' || mode === 'unstable';
        const repair = !stop && mode !== 'late-ack';
        assert.equal(ctx.saveSettingsDebounced.mock.callCount(), repair ? 2 : 1);
        if (stop) {
            assert.ok(ui.dirty && guarded() && !ui.loading);
            assert.equal(ui.alert.textContent, 'settingsPending');
        } else {
            if (repair) {
                if (!after) assert.ok(guarded() && ui.loading);
                disk = ctx.accountStorage.getState();
                assert.notDeepEqual(disk, latest);
                ack(); await tick();
            }
            assert.ok(!ui.dirty && !guarded() && !ui.loading);
        }
        assert.equal(reads, 2 + Number(repair) + Number(after));
        assert.deepEqual(warnings, []);
        assert.equal(ui.form.user.body, 'latest text');
    });
}

for (const phase of ['before-ack', 'during-read']) {
    test('changing account context cannot dismiss the original draft: ' + phase, async t => {
        const { ctx, ui, ack, guarded, events } = settingsHost(t);
        const gate = Promise.withResolvers();
        let reads = 0;
        replaceGlobal(t, 'fetch', async () => {
            reads++;
            await gate.promise;
            return Response.json({ settings: JSON.stringify({ accountStorage: window.savedAccount }) });
        });
        ui.form.user.body = 'original account';
        ui.change(); ui.save(true); await tick();
        const switchAccount = () => {
            window.SillyTavern.getContext = () => ({ ...ctx, accountStorage: { ...ctx.accountStorage } });
        };
        if (phase === 'before-ack') switchAccount();
        ack(); await tick();
        if (phase === 'during-read') switchAccount();
        gate.resolve(); await tick();
        assert.ok(ui.dirty && ui.modal.open && guarded() && !ui.loading);
        assert.equal(ui.alert.textContent, 'settingsPending');
        assert.equal(ui.form.user.body, 'original account');
        assert.equal(events.listenerCount('saved'), 0);
        assert.equal(ctx.saveSettingsDebounced.mock.callCount(), 1);
        assert.equal(reads, phase === 'during-read' ? 1 : 0);
    });
}

test('grid uses webp thumbs for custom artwork, keeps native portraits sharp, observes small libraries, and editor uses persona thumbnails', async t => {
    const { ctx, ui } = setup(t, [{ name: 'A-WithThumb' }, { name: 'B-LegacyArt' }, { name: 'C-NativeOnly' }]);
    const { artThumbUrl, artUrl } = await import('../dist/art.js');
    const { noteAvatarOverwrite, portrait } = await import('../dist/host.js');
    const withThumb = { key: 'aa'.repeat(16), format: 'png', width: 1024, height: 1536, crop: { x: 0, y: 0, size: 512 }, scaled: true, thumb: true };
    const legacyArt = { key: 'bb'.repeat(16), format: 'png', width: 1024, height: 1536, crop: { x: 0, y: 0, size: 512 }, scaled: true };
    ctx.extensionSettings.personaManager.illustrations = { '0.png': withThumb, '1.png': legacyArt };

    const observed = [];
    let callback;
    replaceGlobal(t, 'IntersectionObserver', class {
        constructor(fn) { callback = fn; }
        observe(node) { observed.push(node); }
        unobserve() {}
        disconnect() {}
    });

    ui.grid = true;
    ui.draw();
    const covers = ui.panel.querySelectorAll('.pmx-cover').map(node => node.querySelector('img'));
    assert.equal(covers.length, 3);
    assert.equal(observed.length, 3);
    for (const img of covers) {
        assert.ok(!img.src);
        assert.equal(img.fetchPriority, 'low');
    }
    assert.equal(covers[0].dataset.cover, artThumbUrl(withThumb));
    assert.equal(covers[1].dataset.cover, artUrl(legacyArt, true));
    assert.equal(covers[2].dataset.cover, portrait('2.png'));

    callback(covers.map(target => ({ isIntersecting: true, target })), { unobserve() {} });
    assert.equal(covers[0].src, artThumbUrl(withThumb));
    covers[0].onerror();
    assert.equal(covers[0].src, artUrl(withThumb, true));
    covers[0].onerror();
    assert.equal(covers[0].src, portrait('0.png'));
    covers[0].onerror();
    assert.equal(covers[0].hidden, true);

    const face = ui.panel.querySelector('.pmx-face').querySelector('img');
    assert.match(face.src, /^\/thumbnail\?type=persona&file=0\.png$/);
    face.onerror();
    assert.equal(face.src, portrait('0.png'));
    face.onerror();
    assert.equal(face.hidden, true);

    noteAvatarOverwrite('0.png');
    ui.draw();
    assert.equal(ui.panel.querySelector('.pmx-face').querySelector('img').src, portrait('0.png'));
});
