import { api, fetchImage, hasItem, portrait, preferences, remember } from './host.js';
import { dataUrl, work } from './jobs.js';
import type { Crop, ImageFormat } from './worker.js';

const folder = 'Persona-Manager';
const base = '/user/images/' + folder + '/';

export type Artwork = {
    key: string; format: ImageFormat; width: number; height: number; crop: Crop; scaled: boolean;
};
export type Source = {
    image: Blob; preview: Blob; width: number; height: number; format: ImageFormat; saved?: Artwork;
};
export type DraftArt = { source: Source; crop: Crop; url: string };

// 人设备份属于外部数据。只根据本插件生成的短标识组装地址，绝不把配置中的路径交给浏览器。
export function artwork(id: string | null, refs: Record<string, Artwork> | null = preferences().illustrations ?? null): Artwork | undefined {
    if (!id || !refs || !Object.hasOwn(refs, id)) return;
    const art = refs[id];
    if (!art || typeof art.key !== 'string' || !/^[a-f0-9]{32}$/.test(art.key)
        || !['png', 'jpg', 'webp'].includes(art.format) || typeof art.scaled !== 'boolean') return;
    const { width, height, crop } = art;
    if (!crop || ![width, height, crop.x, crop.y, crop.size].every(Number.isSafeInteger)
        || width < 1 || height < 1 || width > 12288 || height > 12288 || width * height > 20_000_000
        || crop.size < 1 || crop.x < 0 || crop.y < 0 || crop.x + crop.size > width || crop.y + crop.size > height) return;
    return art;
}

export function artUrl(art: Artwork, gallery = false) {
    return base + art.key + (gallery && art.scaled ? '-cover.png' : '.' + art.format);
}

export async function readArtwork(art: Artwork, signal: AbortSignal, cover = false) {
    try { return await fetchImage(artUrl(art, cover), signal, 'photoFail'); }
    catch (e) {
        if (signal.aborted || (e instanceof Error && e.message === 'tooLarge')) throw e;
        throw new Error('artMissing');
    }
}

export async function prepareSource(input: Blob | Artwork, signal: AbortSignal): Promise<Source> {
    const saved = input instanceof Blob ? undefined : input;
    const image = input instanceof Blob ? input : await readArtwork(input, signal);
    const { png, width, height, format } = await work({ kind: 'prepare', image }, signal);
    if (!width || !height || !format) throw new Error('badPng');
    if (saved && (width !== saved.width || height !== saved.height || format !== saved.format)) throw new Error('artMissing');
    return { image, preview: png, width, height, format, ...(saved ? { saved } : {}) };
}

function uniqueKey() {
    const random = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(random, n => n.toString(16).padStart(2, '0')).join('');
}

async function send(endpoint: 'upload' | 'delete', body: BodyInit) {
    return fetch('/api/images/' + endpoint, {
        method: 'POST', headers: api().getRequestHeaders(), mode: 'same-origin', redirect: 'error', cache: 'no-store', body,
    });
}

async function upload(blob: Blob, path: string) {
    const filename = path.slice(base.length);
    const format = filename.slice(filename.lastIndexOf('.') + 1);
    const encoded = await dataUrl(blob);
    // Base64 不含引号，用 Blob 拼合请求，避免 stringify 再复制整张原图的大字符串。
    const prefix = JSON.stringify({ ch_name: folder, filename, format }).slice(0, -1);
    const body = new Blob([prefix, ',"image":"', encoded.slice(encoded.lastIndexOf(',') + 1), '"}'], { type: 'application/json' });
    const response = await send('upload', body);
    if (!response.ok || (await response.json())?.path !== path) throw new Error('artSaveFail');
}

export function linkArtwork(id: string, art?: Artwork) {
    const previous = preferences().illustrations ?? {};
    if (Object.hasOwn(previous, id) ? previous[id] === art : !art) return;
    const next = { ...previous };
    if (art) Object.defineProperty(next, id, { value: art, enumerable: true, writable: true, configurable: true });
    else delete next[id];
    remember({ illustrations: next });
}

function samePixels(expected: HTMLImageElement | ImageBitmap, actual: HTMLImageElement) {
    const ctx = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(16, 32).getContext('2d')
        : Object.assign(document.createElement('canvas'), { width: 16, height: 32 }).getContext('2d');
    if (!ctx) return true;
    ctx.drawImage(expected, 0, 0, 16, 16);
    ctx.drawImage(actual, 0, 16, 16, 16);
    const pixels = ctx.getImageData(0, 0, 16, 32).data;
    let difference = 0;
    const length = pixels.length / 2;
    for (let i = 0; i < length; i++) difference += Math.abs(pixels[i]! - pixels[i + length]!);
    return difference <= length * 3;
}

// 酒馆在头像上传失败、改用默认头像时仍可能返回成功 ID。先复用宿主缓存，只在异常时重新取一次头像。
export async function confirmAvatar(id: string, preview: string, card?: Blob) {
    const expected = new Image(), actual = new Image();
    expected.src = preview;
    const path = portrait(id);
    let timer: number | undefined;
    try {
        const limit = new Promise<never>((_, reject) => { timer = window.setTimeout(reject, 10000); });
        const ready = expected.decode();
        for (const fresh of [false, true]) {
            actual.src = fresh ? path + '?pmx=' + Date.now() : path;
            const [, ok] = await Promise.race([Promise.all([ready, actual.decode().then(() => true, () => false)]), limit]);
            if (!ok || expected.naturalWidth !== actual.naturalWidth || expected.naturalHeight !== actual.naturalHeight) continue;
            if (samePixels(expected, actual)) return;
            // 成品卡可能带 gAMA 等色彩信息。酒馆重编码 PNG 会丢弃它们，按未转换的像素再核对一次。
            if (fresh && card && typeof createImageBitmap === 'function') {
                const raw = createImageBitmap(card, { colorSpaceConversion: 'none' }).then(bitmap => {
                    try { return !!actual.naturalWidth && samePixels(bitmap, actual); }
                    finally { bitmap.close(); }
                });
                if (await Promise.race([raw, limit])) return;
            }
        }
    } catch {
        // 超时、解码失败和头像不匹配均应保留草稿。
    } finally {
        clearTimeout(timer);
        expected.removeAttribute('src');
        actual.removeAttribute('src');
    }
    throw new Error('avatarPending');
}

// 只回收本次尝试中新建、已获服务器确认且未绑定的文件。已保存的原件可能仍由副本或备份引用。
async function undo(paths: string[]) {
    await Promise.allSettled(paths.map(path => send('delete', JSON.stringify({ path }))));
}

export async function storeWithArtwork(pending: DraftArt | undefined, write: () => Promise<string>) {
    if (!pending) return write();
    const { source, crop } = pending;
    const { width, height, format, saved } = source;
    const art: Artwork = saved ? { ...saved, crop } : {
        key: uniqueKey(), width, height, format, crop,
        scaled: Math.max(width, height) > 1024 || source.image.size > 3 * 1024 * 1024,
    };
    const paths: string[] = [];
    if (!saved) {
        try {
            const full = artUrl(art);
            await upload(source.image, full);
            paths.push(full);
            if (art.scaled) {
                const cover = artUrl(art, true);
                await upload(source.preview, cover);
                paths.push(cover);
            }
        } catch {
            await undo(paths);
            throw new Error('artSaveFail');
        }
    }
    let id: string;
    try {
        id = await write();
        if (!hasItem(id)) throw new Error('saveFail');
    } catch (error) {
        await undo(paths);
        throw error;
    }
    linkArtwork(id, art);
    return id;
}
