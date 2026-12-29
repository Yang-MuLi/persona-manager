import { compact, detachCard, finishPng, inputLimit, photoFormat, readPng, renderPhoto } from './png.js';
import type { BackupFrame, Extract, Profile } from './profile.js';
import type { Book } from './lore.js';

export type Crop = { x: number; y: number; size: number };
export type ImageFormat = 'png' | 'jpg' | 'webp';
export type Job = { image: Blob } & (
    { kind: 'open' } | { kind: 'photo' } | { kind: 'prepare' } | { kind: 'crop'; crop: Crop; nativeFrame?: boolean } |
    { kind: 'save'; person: Profile; book?: Book; fullResolution?: boolean; archive?: { frame?: BackupFrame };
        expectedSize?: { width: number; height: number; format: ImageFormat } }
);
// 两个标记只在 imageBatch 的串行任务中使用。每个批次拥有自己的线程。
export type Request = Job & { keepImage?: boolean; reuseImage?: boolean };
export type Output = {
    png: Blob; card?: Extract; width?: number; height?: number; format?: ImageFormat;
    artwork?: BackupFrame & { image: Blob; preview: Blob }; crc32?: number;
};
const channel = globalThis as unknown as {
    onmessage: (e: MessageEvent<Request>) => void;
    postMessage: (value: Output | { error: string }) => void;
};

// 只保留已校验过的干净 PNG 片段及 CRC。取景、正文、书、文件名始终来自本次请求。
let previous: Pick<Awaited<ReturnType<typeof readPng>>, 'matches' | 'save'> | undefined;
async function processImage(job: Request): Promise<Output> {
    const { image } = job;
    if (image.size > inputLimit) throw new Error('tooLarge');
    const ready = previous;
    previous = undefined;
    if (job.reuseImage && ready && job.kind === 'save' && job.archive?.frame &&
        job.expectedSize?.format === 'png' && ready.matches(job.expectedSize)) {
        if (job.keepImage) previous = ready;
        return detachCard(ready.save(job.person, job.book, job.archive.frame), image);
    }
    const format = job.kind === 'open' && image.size < 1024 * 1024 ? 'png' : await photoFormat(image);
    if (job.kind === 'save' && job.expectedSize && format !== job.expectedSize.format) throw new Error('artMissing');
    if (job.kind === 'prepare' || job.kind === 'crop') {
        // 只验证手选 PNG 的结构与校验和。解码需要保留原文件的方向信息，不读取内嵌角色设定。
        if (format === 'png') await readPng(image, job);
        return renderPhoto(job, format);
    }
    if (format === 'png') {
        const chunks = await readPng(image, job);
        const result = await finishPng(job, chunks);
        // eXIf 可能触发重绘，原片段并不代表最终像素。
        if (job.keepImage && !chunks.hasExif) previous = { matches: chunks.matches, save: chunks.save };
        return result;
    }
    if (job.kind === 'open') throw new Error('badPng');
    const png = job.kind === 'save' && job.fullResolution
        ? (await renderPhoto(job, format)).png : await compact(image, false);
    if (job.kind !== 'save') return { png };
    const chunks = await readPng(png, job);
    if (job.expectedSize && !chunks.matches(job.expectedSize)) throw new Error('artMissing');
    return chunks.save(job.person, job.book, job.archive?.frame);
}

channel.onmessage = async ({ data }) => {
    try { channel.postMessage(await processImage(data)); }
    catch (e) { channel.postMessage({ error: e instanceof Error ? e.message : 'badPng' }); }
};
