export function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
}

// 选择器里的组合键不能顺手选中刚获得焦点的候选项。保留普通回车和输入法选词。
export function preventModifiedEnter(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.ctrlKey || event.altKey || event.metaKey) &&
        !event.isComposing && event.keyCode !== 229) event.preventDefault();
}

// 浏览器接管下载后再释放地址，避免在 WebView 读取大件之前失效。
export function downloadFile(file: Blob, name: string) {
    const link = make('a');
    const url = URL.createObjectURL(file);
    try {
        link.href = url;
        link.download = name;
        link.click();
    } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// 原生矢量线稿，不依赖图标字体、外部资源或用户提供的 HTML。
const paths = {
    mark: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM11 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM5 16q3.5-5 7 0M15 10h4M15 14h3',
    tag: 'M3 4v8l9 9 9-9-9-9H4a1 1 0 0 0-1 1ZM9 7.5A1.5 1.5 0 1 1 6 7.5a1.5 1.5 0 0 1 3 0Z',
    noTag: 'M3 3l18 18M8 3h4l9 9-3.5 3.5M15 18l-3 3-9-9V7',
    note: 'M5 3h14a1 1 0 0 1 1 1v11l-6 6H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 21v-6h6M8 8h8M8 12h5',
    tools: 'M3 6h4m4 0h10M3 17h10m4 0h4M11 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm6 11a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
    menu: 'M5 12h.1M12 12h.1M19 12h.1m-14-1a1 1 0 1 0 .1 0M12 11a1 1 0 1 0 .1 0M19 11a1 1 0 1 0 .1 0',
    duplicate: 'M9 8h10q2 0 2 2v9q0 2-2 2H9q-2 0-2-2v-9q0-2 2-2ZM16 5V4q0-1-2-1H5Q3 3 3 5v10q0 1 1 1',
    trash: 'M3 6h18M6 6l1 14h10l1-14M9 6V3h6v3M10 10v6M14 10v6',
    crop: 'M6 2v14q0 2 2 2h14M2 6h14q2 0 2 2v14M11 13l3-3',
    expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
    sort: 'M8 20V4m0 0L4 8m4-4 4 4M16 4v16m0 0 4-4m-4 4-4-4',
    lock: 'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM7 10V7a5 5 0 0 1 10 0v3M12 14v3',
    edit: 'M4 16l13-13 4 4-13 13-5 1ZM14 6l4 4',
    chat: 'M4 4h16v13H9l-5 4ZM8 9h8m-8 4h5',
    home: 'M3 11l9-8 9 8m-16-1v11h5v-7h4v7h5V10',
    stats: 'M4 20V10h3v10Zm7 0V4h3v16Zm7 0v-7h3v7Z',
    help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 5 2l-2 2v1M12 17h.02',
    plus: 'M5 12h14M12 5v14', close: 'M6 6l12 12M6 18 18 6',
    upload: 'M12 16V3m0 0L7 8m5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
    download: 'M12 3v13m0 0 5-5m-5 5-5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
    star: 'M12 2.7l2.9 6 6.6.9-4.8 4.7 1.2 6.6L12 17.8l-5.9 3.1 1.2-6.6-4.8-4.7 6.6-.9Z',
    search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0Zm-1.7 4.8L21 21',
    swap: 'M4 8h16l-4-4m4 12H4l4 4', check: 'M4 12l5 5L20 6',
    book: 'M5 19a2 2 0 0 1 2-2h12V3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12m-2-4v4M9 7h6',
    photo: 'M4 6h4l1-2h6l1 2h4q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V8q0-2 2-2M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
    grid: 'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z',
    list: 'M4 5h2m4 0h10M4 12h2m4 0h10M4 19h2m4 0h10',
    prev: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7',
    user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 20a8 6 0 1 1 16 0',
    globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c-5 5-5 15 0 20 5-5 5-15 0-20Z',
    caret: 'M5 9l7 7 7-7',
};
export type Glyph = keyof typeof paths;
export function icon(key: Glyph) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'pmx-glyph');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', paths[key]);
    svg.append(path);
    return svg;
}

export function button(name: string, run: () => void, glyph?: Glyph, cls = '', small = false) {
    const node = make('button', 'pmx-btn ' + cls);
    node.type = 'button';
    node.title = name;
    node.setAttribute('aria-label', name);
    node.onclick = run;
    if (glyph) node.append(icon(glyph));
    if (small) node.classList.add('pmx-icon');
    else node.append(make('span', '', name));
    return node;
}
