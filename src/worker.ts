import { compact, finishPng, inputLimit, inspectPng, inspectFile, needsOrientation, photoFormat, renderPhoto } from './png.js';
import type { BackupFrame, Extract, Profile } from './profile.js';
import type { Book } from './lore.js';

export type Crop = { x: number; y: number; size: number };
export type ImageFormat = 'png' | 'jpg' | 'webp';
export type Job = { image: Blob } & (
    { kind: 'open' } | { kind: 'photo' } | { kind: 'prepare' } | { kind: 'crop'; crop: Crop; nativeFrame?: boolean } |
    { kind: 'save'; person: Profile; book?: Book; fullResolution?: boolean; archive?: { frame?: BackupFrame } }
);
export type Output = {
    png: Blob; card?: Extract; width?: number; height?: number; format?: ImageFormat;
    artwork?: BackupFrame & { image: Blob; preview: Blob }; crc32?: number;
};
const channel = globalThis as unknown as {
    onmessage: (e: MessageEvent<Job>) => void;
    postMessage: (value: Output | { error: string }) => void;
};

const streams = (image: Blob) => image.size >= 8 * 1024 * 1024 && typeof image.stream === 'function';

async function readPng(image: Blob, job: Job) {
    if (image.size > inputLimit) throw new Error('tooLarge');
    const archive = job.kind === 'save' && !!job.archive;
    if (streams(image)) return inspectFile(image, archive);
    const buffer = await image.arrayBuffer();
    const view = new DataView(buffer);
    // 小头像会留在草稿里。压缩大图和直接导出时才借用原文件的分片。
    const large = buffer.byteLength >= 24 && (view.getUint32(16) > 1024 || view.getUint32(20) > 1024);
    const borrow = large || (job.kind !== 'open' && job.kind !== 'photo');
    return inspectPng(buffer, borrow ? image : undefined, archive);
}

async function processImage(job: Job): Promise<Output> {
    const { image } = job;
    if (image.size > inputLimit) throw new Error('tooLarge');
    const format = job.kind === 'open' && image.size < 1024 * 1024 ? 'png' : await photoFormat(image);
    if (job.kind === 'prepare' || job.kind === 'crop') {
        // 只验证手选 PNG 的结构与校验和。解码需要保留原文件的方向信息，不读取内嵌角色设定。
        if (format === 'png') await readPng(image, job);
        return renderPhoto(job, format);
    }
    if (format === 'png') {
        const chunks = await readPng(image, job);
        if (!needsOrientation(job, chunks)) return finishPng(job, chunks, streams(image));
    }
    if (job.kind === 'open') throw new Error('badPng');
    const png = job.kind === 'save' && job.fullResolution
        ? (await renderPhoto(job, format)).png : await compact(image, false);
    if (job.kind !== 'save') return { png };
    const chunks = await readPng(png, job);
    return chunks.save(job.person, job.book, job.archive?.frame);
}

channel.onmessage = async ({ data }) => {
    try { channel.postMessage(await processImage(data)); }
    catch (e) { channel.postMessage({ error: e instanceof Error ? e.message : 'badPng' }); }
};
