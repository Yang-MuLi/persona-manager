import { button, make } from './dom.js';
import { api, fetchImage, fileSegment } from './host.js';
import type { Library } from './library.js';

export function directory(s: Library) {
    if (!s.modal.open || s.abort.signal.aborted || s.loading) return;
    const pop = s.popup(s.tr('chooseCharacter'), 'pmx-directory');
    const search = make('input');
    search.type = 'search';
    search.placeholder = s.tr('findCharacter');
    search.setAttribute('aria-label', search.placeholder);
    const panel = make('div', 'pmx-characters');
    const characters = api().characters.flatMap(c => {
        const file = c?.avatar;
        if (!file || /[\\/\x00-\x1f]/.test(file) || !/\.png$/i.test(file)) return [];
        const name = c.name || file;
        return [{ file, name, index: (name + ' ' + file).normalize('NFC').toLocaleLowerCase() }];
    });
    let shown = 0;
    let matches = characters;
    const more = button(s.tr('more'), () => paint(), 'caret');
    function paint() {
        const advance = document.activeElement === more;
        let first: HTMLButtonElement | undefined;
        for (const item of matches.slice(shown, shown + 30)) {
            const entry = button(item.name, () => {
                pop.close();
                s.openCard(async signal => {
                    if (!api().characters.some(c => c?.avatar === item.file)) throw new Error('missing');
                    return fetchImage('/characters/' + fileSegment(item.file), signal, 'badPng');
                }, item.file);
            }, undefined, 'pmx-character');
            entry.title = item.file;
            const img = make('img');
            img.alt = '';
            img.loading = 'lazy';
            img.src = '/thumbnail?type=avatar&file=' + encodeURIComponent(item.file);
            const text = entry.querySelector('span')!;
            text.append(make('small', '', item.file));
            entry.prepend(img);
            panel.append(entry);
            first ??= entry;
        }
        // 先交接键盘焦点再移除按钮。筛选、输入法选词时仍让搜索框保留焦点。
        if (advance) (first ?? search).focus({ preventScroll: true });
        more.remove();
        shown += 30;
        if (!matches.length) panel.append(make('p', 'pmx-muted', s.tr('noCharacters')));
        if (shown < matches.length) panel.append(more);
    }
    let last = '';
    const filter = () => {
        const value = search.value.trim().normalize('NFC').toLocaleLowerCase();
        if (value === last) return;
        last = value;
        shown = 0;
        matches = value ? characters.filter(c => c.index.includes(value)) : characters;
        panel.replaceChildren();
        panel.scrollTop = 0;
        paint();
    };
    search.addEventListener('input', event => { if (!(event as InputEvent).isComposing) filter(); });
    search.addEventListener('compositionend', filter);
    pop.onkeydown = event => {
        // 组合键不能顺手选中刚获得焦点的角色。普通回车与原生 Esc 保持原行为。
        if (event.key === 'Enter' && (event.ctrlKey || event.altKey || event.metaKey) &&
            !event.isComposing && event.keyCode !== 229) event.preventDefault();
    };
    pop.append(search, panel);
    pop.showModal();
    paint();
    search.focus();
}
