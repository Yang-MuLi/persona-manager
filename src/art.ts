import { api, fetchImage, hasItem, linkedPreferences, portrait, remember } from './host.js';
import { boundedRead, dataUrl, work } from './jobs.js';
import type { BackupFrame } from './profile.js';
import type { Crop, ImageFormat } from './worker.js';

const folder = 'Persona-Manager';
const base = '/user/images/' + folder + '/';

export type Artwork = {
    key: string; format: ImageFormat; width: number; height: number; crop: Crop; scaled: boolean; thumb?: boolean;
};
export type Source = {
    image: Blob; preview: Blob; thumb?: Blob; width: number; height: number; format: ImageFormat; saved?: Artwork;
};
export type DraftArt = { source: Source; crop: Crop; url: string };

// 人设备份属于外部数据。只根据本插件生成的短标识组装地址，绝不把配置中的路径交给浏览器。
export function artwork(id: string | null, refs: Record<string, Artwork> | null = id ? linkedPreferences(id).illustrations ?? null : null): Artwork | undefined {
    if (!id || !refs || !Object.hasOwn(refs, id)) return;
    const art = refs[id];
    if (!art || typeof art.key !== 'string' || !/^[a-f0-9]{32}$/.test(art.key)
        || !['png', 'jpg', 'webp'].includes(art.format) || typeof art.scaled !== 'boolean'
        || (art.thumb !== undefined && typeof art.thumb !== 'boolean')) return;
    const { width, height, crop } = art;
    if (!crop || ![width, height, crop.x, crop.y, crop.size].every(Number.isSafeInteger)
        || width < 1 || height < 1 || width > 12288 || height > 12288 || width * height > 20_000_000
        || crop.size < 1 || crop.x < 0 || crop.y < 0 || crop.x + crop.size > width || crop.y + crop.size > height) return;
    return art;
}

export function artUrl(art: Artwork, gallery = false) {
    return base + art.key + (gallery && art.scaled ? '-cover.png' : '.' + art.format);
}

// 网格卡片优先使用轻量的 420px WebP 缩略图；旧卡没有 thumb 标记时自然回退到 -cover.png 或原图。
export function artThumbUrl(art: Artwork) {
    return art.thumb ? base + art.key + '-thumb.webp' : undefined;
}

export function sameArt(a?: Artwork | null, b?: Artwork | null) {
    return a === b || !!a && !!b && a.key === b.key && a.format === b.format && a.scaled === b.scaled &&
        (a.thumb ?? false) === (b.thumb ?? false) &&
        a.width === b.width && a.height === b.height && a.crop.x === b.crop.x && a.crop.y === b.crop.y && a.crop.size === b.crop.size;
}

function coverFrame(art: Artwork): BackupFrame {
    const ratio = Math.min(1, 1024 / Math.max(art.width, art.height));
    const scaled = (n: number) => Math.round(n * ratio);
    const width = Math.max(1, scaled(art.width)), height = Math.max(1, scaled(art.height));
    const size = Math.min(width, height, Math.max(1, scaled(art.crop.size)));
    return { width, height, crop: { size, x: Math.min(width - size, scaled(art.crop.x)), y: Math.min(height - size, scaled(art.crop.y)) } };
}

// 导出和备份使用同一份尺寸。只有备份会把取景位置写进 PNG。
export function exportArt(art: Artwork, cover: boolean) {
    const frame = cover ? coverFrame(art) : { width: art.width, height: art.height, crop: art.crop };
    const format: ImageFormat = cover ? 'png' : art.format;
    return { frame, expectedSize: { width: frame.width, height: frame.height, format } };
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
    const { png, thumb, width, height, format } = await work({ kind: 'prepare', image }, signal);
    if (!width || !height || !format) throw new Error('badPng');
    if (saved && (width !== saved.width || height !== saved.height || format !== saved.format)) throw new Error('artMissing');
    return { image, preview: png, ...(thumb ? { thumb } : {}), width, height, format, ...(saved ? { saved } : {}) };
}

function uniqueKey() {
    const random = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(random, n => n.toString(16).padStart(2, '0')).join('');
}

async function send(endpoint: 'upload' | 'delete', body: BodyInit, signal?: AbortSignal) {
    return fetch('/api/images/' + endpoint, {
        method: 'POST', headers: api().getRequestHeaders(), mode: 'same-origin', redirect: 'error', cache: 'no-store', body, signal: signal ?? null,
    });
}

type Upload = { path: string; blob: Blob; confirmed: boolean };
type Attempt = { key: string; owner: ReturnType<typeof api>['powerUserSettings']; files: Upload[] };
// 每张草稿只留最近一次未确认的清理，放弃草稿时一同释放。
const pendingCleanup = new WeakMap<Source, Attempt>();

// 回执可能在文件写入后中断。只核对本次随机生成的路径，绝不读取或删除响应提供的其他地址。
async function uploadedBytesMatch({ blob, path }: Upload, signal: AbortSignal) {
    const file = await fetchImage(path, signal, 'photoFail');
    if (file.size !== blob.size) return false;
    const step = 256 * 1024;
    for (let i = 0; i < file.size; i += step) {
        if (signal.aborted) return false;
        const a = new Uint8Array(await blob.slice(i, i + step).arrayBuffer());
        const b = new Uint8Array(await file.slice(i, i + step).arrayBuffer());
        for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) return false;
    }
    return true;
}

async function upload(blob: Blob, path: string, attempt: Attempt) {
    const filename = path.slice(base.length);
    const format = filename.slice(filename.lastIndexOf('.') + 1);
    const encoded = await dataUrl(blob);
    // Base64 不含引号，用 Blob 拼合请求，避免 stringify 再复制整张原图的大字符串。
    const prefix = JSON.stringify({ ch_name: folder, filename, format }).slice(0, -1);
    const body = new Blob([prefix, ',"image":"', encoded.slice(encoded.lastIndexOf(',') + 1), '"}'], { type: 'application/json' });
    const file = { path, blob, confirmed: false };
    attempt.files.push(file);
    const response = await send('upload', body);
    if (!response.ok || (await response.json())?.path !== path) throw new Error('artSaveFail');
    file.confirmed = true;
}

export function inheritArtwork(id: string, from: string) {
    if (!Object.hasOwn(linkedPreferences(id).illustrations ?? {}, id)) linkArtwork(id, artwork(from));
}

export function linkArtwork(id: string, art?: Artwork) {
    const previous = linkedPreferences(id).illustrations ?? {};
    if (art ? sameArt(artwork(id, previous), art) : !Object.hasOwn(previous, id)) return;
    const next = { ...previous };
    if (art) Object.defineProperty(next, id, { value: art, enumerable: true, writable: true, configurable: true });
    else delete next[id];
    remember({ illustrations: next }, id);
}

function samePixels(expected: HTMLImageElement | ImageBitmap, actual: HTMLImageElement) {
    const { naturalWidth: width, naturalHeight: height } = actual;
    // 复制原生头像时可能没有经过管理器的 1024 像素缩放，仍按导入图上限和分条预算核对。
    if (!width || !height || width > 12288 || height > 12288 || width * height > 20_000_000) return false;
    // 原尺寸分条逐像素核对，眼睛、饰品等局部修改不会被整图均值掩盖。单次回读最多 1 MiB。
    const rows = Math.min(height, Math.floor(128 * 1024 / width));
    const options = { willReadFrequently: true };
    const ctx = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, rows * 2).getContext('2d', options)
        : Object.assign(document.createElement('canvas'), { width, height: rows * 2 }).getContext('2d', options);
    if (!ctx || !('getImageData' in ctx)) throw new Error('avatarPending');
    const length = width * rows;
    for (let y = 0; y < height; y += rows) {
        const n = Math.min(rows, height - y);
        // copy 先清掉上一条，透明像素不能与旧画面混合。
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(expected, 0, y, width, n, 0, 0, width, n);
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(actual, 0, y, width, n, 0, rows, width, n);
        const pixels = ctx.getImageData(0, 0, width, rows * 2).data;
        if (ctx.isContextLost?.() || pixels.length !== length * 8) throw new Error('avatarPending');
        // 每个像素的 RGBA 一起比较，共用原缓冲区，透明度也不能漏。
        const rgba = new Uint32Array(pixels.buffer, pixels.byteOffset, length * 2);
        for (let i = 0; i < width * n; i++) if (rgba[i] !== rgba[i + length]) return false;
    }
    return true;
}

// 重新应用取景只读一次。刚上传的头像可能稍晚才可见，写入确认允许再试一次。
export async function avatarMatches(id: string, preview: string, options: { signal: AbortSignal } | { uploaded: Blob | undefined }) {
    const signal = 'signal' in options ? options.signal : undefined;
    const card = 'uploaded' in options ? options.uploaded : undefined;
    if (signal?.aborted) return false;
    const expected = new Image(), actual = new Image();
    expected.src = preview;
    const path = portrait(id);
    let timer: number | undefined;
    let cancel!: () => void;
    try {
        const limit = new Promise<never>((_, reject) => {
            cancel = () => reject();
            signal?.addEventListener('abort', cancel, { once: true });
            timer = window.setTimeout(cancel, 10000);
        });
        const ready = expected.decode();
        for (const retry of (signal ? [false] : [false, true])) {
            actual.src = path + '?pmx=' + uniqueKey();
            const [, ok] = await Promise.race([Promise.all([ready, actual.decode().then(() => true, () => false)]), limit]);
            if (!ok || expected.naturalWidth !== actual.naturalWidth || expected.naturalHeight !== actual.naturalHeight) continue;
            if (samePixels(expected, actual)) return true;
            // 酒馆重编码 PNG 时可能去掉色彩信息，再按成品卡的原始像素核对一次。
            if (retry && card && typeof createImageBitmap === 'function') {
                const raw = createImageBitmap(card, { colorSpaceConversion: 'none' }).then(bitmap => {
                    try { return bitmap.width === actual.naturalWidth && bitmap.height === actual.naturalHeight && samePixels(bitmap, actual); }
                    finally { bitmap.close(); }
                });
                if (await Promise.race([raw, limit])) return true;
            }
        }
    } catch {
        // 超时、解码失败和头像不匹配均应保留草稿。
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        expected.removeAttribute('src');
        actual.removeAttribute('src');
    }
    return false;
}

// 酒馆在头像上传失败、改用默认头像时仍可能返回成功 ID。
export async function confirmAvatar(id: string, preview: string, card?: Blob) {
    if (!await avatarMatches(id, preview, { uploaded: card })) throw new Error('avatarPending');
}

function inUse({ owner, key }: Attempt) {
    const ctx = api();
    if (owner !== ctx.powerUserSettings) return true;
    const prefs = ctx.extensionSettings?.personaManager;
    return Object.values(prefs?.illustrations ?? {}).some(art => art?.key === key) ||
        Object.values(prefs?.unlinked ?? {}).some(rows => Array.isArray(rows) && rows.some(row => row?.illustration?.key === key));
}

// 一次清理共用一个截止时间。失败后只在同一草稿主动重试时再查一次，旧回执不能证明现在的文件仍归本次上传。
async function undo(attempt: Attempt, retry = false) {
    const remaining = new Set(attempt.files);
    let protectedFile = false;
    await boundedRead(new AbortController(), signal => Promise.allSettled(attempt.files.map(async file => {
        let matches = !retry && file.confirmed;
        if (!matches && !inUse(attempt)) {
            try { matches = await uploadedBytesMatch(file, signal); }
            catch (error) {
                // 同源文件路由明确回复 404 时没有可回收的文件。断线和 5xx 仍要保留核对机会。
                if (error instanceof Error && error.cause === 404) remaining.delete(file);
                return;
            }
        }
        if (!matches || inUse(attempt)) {
            protectedFile = true;
            remaining.delete(file); // 已有关联或同名异图，永远不再碰它。
            return;
        }
        if (signal.aborted) return;
        const response = await send('delete', JSON.stringify({ path: file.path }), signal);
        if (response.ok || response.status === 404) remaining.delete(file);
    })), 5000).catch(() => {});
    return { protectedFile, files: [...remaining] };
}

async function rollback(source: Source, attempt: Attempt, error: unknown): Promise<never> {
    if (!attempt.files.length) throw error;
    const { files, protectedFile } = await undo(attempt);
    if (files.length) pendingCleanup.set(source, { ...attempt, files });
    if (files.length || protectedFile) {
        throw new Error(error instanceof Error ? error.message : 'failed', { cause: 'artCleanupPending' });
    }
    throw error;
}

export async function storeWithArtwork(pending: DraftArt | undefined, write: () => Promise<string>, verify?: () => void) {
    if (!pending) return write();
    const { source, crop } = pending;
    const { width, height, format, saved } = source;
    const art: Artwork = saved ? { ...saved, crop } : {
        key: uniqueKey(), width, height, format, crop,
        scaled: Math.max(width, height) > 1024 || source.image.size > 3 * 1024 * 1024,
        ...(source.thumb ? { thumb: true } : {}),
    };
    const attempt: Attempt = { key: art.key, owner: api().powerUserSettings, files: [] };
    if (!saved) {
        const previous = pendingCleanup.get(source);
        if (previous) {
            pendingCleanup.delete(source);
            await undo(previous, true);
        }
        try {
            await upload(source.image, artUrl(art), attempt);
            if (art.scaled) await upload(source.preview, artUrl(art, true), attempt);
            if (art.thumb && source.thumb) await upload(source.thumb, artThumbUrl(art)!, attempt);
        } catch {
            return rollback(source, attempt, new Error('artSaveFail'));
        }
    }
    let id: string;
    try {
        id = await write();
        // 异步确认头像期间，原版转人设可以把同一文件名换给另一份记录。
        verify?.();
        if (!hasItem(id)) throw new Error('saveFail');
    } catch (error) {
        return rollback(source, attempt, error);
    }
    linkArtwork(id, art);
    return id;
}
