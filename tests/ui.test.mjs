import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { Library, draft } from '../dist/library.js';
import { list } from '../dist/host.js';
import { actions, tools } from '../dist/management.js';
import { emptyProfile, selectText } from '../dist/profile.js';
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

test('only names at risk on native character import get a filename notice', t => {
    const { ui, ctx, settings } = setup(t);
    ctx.characterCards = { import: assert.fail };
    for (const name of ['银杏', '银/杏', '银:杏', '银杏.', 'CON', '???', '图'.repeat(86)]) {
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
