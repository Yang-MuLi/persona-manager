import { button, make } from './dom.js';
import type { Library } from './library.js';
import type { Crop } from './worker.js';

type Preview = { url: string; width: number; height: number };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)));

export function chooseCrop(s: Library, image: Preview, initial?: Crop): Promise<Crop | null> {
    const { width, height } = image;
    const signal = s.abort.signal;
    if (signal.aborted || ![width, height].every(n => Number.isSafeInteger(n) && n > 0)) return Promise.resolve(null);
    const max = Math.min(width, height);
    // 缩小封面上的取景可能小于新建选框的常规下限，打开后直接确认也要保留原位置。
    const restored = initial && [initial.x, initial.y, initial.size].every(Number.isSafeInteger) &&
        initial.x >= 0 && initial.y >= 0 && initial.size >= 1 &&
        initial.x + initial.size <= width && initial.y + initial.size <= height ? initial : undefined;
    const min = Math.max(1, Math.min(32, Math.floor(max / 12), restored?.size ?? max));
    const portrait = height > width * 1.2;
    const side = clamp(max * (portrait ? .56 : .92), min, max);
    const start = { x: (width - side) / 2, y: portrait ? height * .055 : (height - side) / 2, size: side };
    const pop = s.popup(s.tr('cropTitle'), 'pmx-crop');
    const layout = make('div', 'pmx-crop-layout');
    const board = make('div', 'pmx-crop-board');
    const surface = make('div', 'pmx-crop-surface');
    surface.style.aspectRatio = width + ' / ' + height;
    surface.style.width = 'min(100%, calc(var(--pmx-crop-height) * ' + width / height + '))';
    surface.tabIndex = 0;
    surface.setAttribute('role', 'group');
    surface.setAttribute('aria-label', s.tr('cropTitle'));
    surface.setAttribute('aria-description', s.tr('cropKeys'));
    surface.title = s.tr('cropKeys');
    const frame = make('div', 'pmx-crop-frame');
    for (const corner of ['nw', 'ne', 'se', 'sw']) {
        const handle = make('span');
        handle.dataset.corner = corner;
        frame.append(handle);
    }
    const art = make('img');
    art.alt = '';
    art.draggable = false;
    surface.append(art, frame);
    board.append(surface);

    const aside = make('div', 'pmx-crop-aside');
    const preview = make('div', 'pmx-crop-preview');
    const sample = make('div', 'pmx-crop-sample');
    const face = make('img');
    face.alt = '';
    face.draggable = false;
    sample.append(face);
    preview.append(sample, make('strong', '', s.tr('cropPreview')));
    const control = make('label', 'pmx-crop-control');
    const caption = make('div', 'pmx-line');
    const sizeLabel = make('span', 'pmx-muted');
    caption.append(make('span', 'pmx-fill', s.tr('cropSize')), sizeLabel);
    const slider = make('input');
    slider.type = 'range';
    slider.setAttribute('aria-label', s.tr('cropSize'));
    slider.min = String(min);
    slider.max = String(max);
    control.append(caption, slider);
    aside.append(preview, control, make('p', 'pmx-muted', s.tr('cropHint')));
    layout.append(board, aside);

    // 坐标始终以原图像素计算。预览图可能已缩小，横竖屏切换也不应改变最终选区。
    let crop: Crop;
    let centerX: number, centerY: number;
    function place({ x, y, size }: Crop, keepCenter = false) {
        size = clamp(size, min, max);
        x = clamp(x, 0, width - size);
        y = clamp(y, 0, height - size);
        crop = { x, y, size };
        if (!keepCenter) { centerX = x + size / 2; centerY = y + size / 2; }
        frame.style.left = 100 * x / width + '%';
        frame.style.top = 100 * y / height + '%';
        frame.style.width = 100 * size / width + '%';
        frame.style.height = 100 * size / height + '%';
        face.style.width = 100 * width / size + '%';
        face.style.height = 100 * height / size + '%';
        face.style.left = -100 * x / size + '%';
        face.style.top = -100 * y / size + '%';
        slider.value = String(size);
        slider.style.setProperty('--pmx-crop-progress', 100 * (size - min) / Math.max(1, max - min) + '%');
        sizeLabel.textContent = size + ' px';
    }
    function resize(n: number) {
        const size = clamp(n, min, max);
        place({ x: centerX - size / 2, y: centerY - size / 2, size }, true);
    }
    slider.oninput = () => resize(slider.valueAsNumber);
    surface.onkeydown = e => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const step = e.shiftKey ? Math.max(5, Math.round(max / 40)) : 1;
        const { x, y, size } = crop;
        switch (e.key) {
            case 'ArrowLeft': place({ x: x - step, y, size }); break;
            case 'ArrowRight': place({ x: x + step, y, size }); break;
            case 'ArrowUp': place({ x, y: y - step, size }); break;
            case 'ArrowDown': place({ x, y: y + step, size }); break;
            case '+': case '=': resize(size + step); break;
            case '-': case '_': resize(size - step); break;
            default: return;
        }
        e.preventDefault();
    };

    // 极窄的竖图也允许从两侧空白处点选，仍按真实图面坐标夹紧。
    board.onpointerdown = e => {
        if (e.button !== 0 || !e.isPrimary || surface.onpointermove) return;
        const rect = surface.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const kx = width / rect.width, ky = height / rect.height;
        e.preventDefault();
        surface.focus({ preventScroll: true });
        surface.setPointerCapture(e.pointerId);
        const target = e.target as HTMLElement;
        const corner = target.dataset.corner;
        if (!frame.contains(target)) {
            place({ x: (e.clientX - rect.left) * kx - crop.size / 2, y: (e.clientY - rect.top) * ky - crop.size / 2, size: crop.size });
        }
        const { x, y, size } = crop;
        surface.onpointermove = move => {
            if (move.pointerId !== e.pointerId) return;
            const dx = (move.clientX - e.clientX) * kx, dy = (move.clientY - e.clientY) * ky;
            if (!corner) { place({ x: x + dx, y: y + dy, size }); return; }
            // 固定对角，向边缘拖动时限制边长，不能让选框另一端跟着滑走。
            const left = corner.endsWith('w'), top = corner.startsWith('n');
            const limit = Math.min(left ? x + size : width - x, top ? y + size : height - y);
            const next = clamp(size + ((left ? -dx : dx) + (top ? -dy : dy)) / 2, min, limit);
            place({ x: left ? x + size - next : x, y: top ? y + size - next : y, size: next });
        };
        surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = end => {
            if (end.pointerId !== e.pointerId) return;
            surface.onpointermove = surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = null;
        };
    };

    const foot = make('div', 'pmx-line pmx-crop-actions');
    const reset = button(s.tr('cropReset'), () => place(start), undefined, 'pmx-ghost');
    const use = button(s.tr('cropUse'), () => pop.close('apply'), 'check', 'pmx-primary');
    foot.append(reset, button(s.tr('cancel'), () => pop.close()), use);
    pop.append(layout, foot);
    place(restored ?? start);
    use.disabled = true;
    art.onload = () => { use.disabled = false; };
    art.onerror = () => { if (pop.open) { pop.close(); s.note(s.tr('photoFail'), true); } };
    art.src = face.src = image.url;
    pop.showModal();
    surface.focus({ preventScroll: true });
    return new Promise(resolve => {
        const finish = () => {
            signal.removeEventListener('abort', finish);
            pop.removeEventListener('close', finish);
            if (pop.open) pop.close();
            resolve(!signal.aborted && pop.returnValue === 'apply' ? crop : null);
        };
        signal.addEventListener('abort', finish);
        pop.addEventListener('close', finish);
    });
}
