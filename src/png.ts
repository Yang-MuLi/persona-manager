import { extract, forCharacter, imageLimit, type BackupFrame, type Profile } from './profile.js';
import type { Book } from './lore.js';
import type { ImageFormat, Job, Output } from './worker.js';

const header = [137, 80, 78, 71, 13, 10, 26, 10];
const letters = new TextDecoder('ascii');
const utf8 = new TextDecoder('utf-8', { fatal: true });
const maxEncoded = 8 * 1024 * 1024;
// 酒馆把 V2 的正文、注释等兼容字段再写到根层，同时嵌入 chara 和 ccv3。
// 双格式输入只解码首选的 ccv3，允许它多带 3 MiB 原始 JSON。导出、单块和总文件限制不变。
const maxPaired = 12 * 1024 * 1024;
export const inputLimit = imageLimit;
const maxPixels = 20_000_000;
const portraitLimit = 3 * 1024 * 1024;
const polynomial = 0xedb88320;
// CRC-32 的 8 KiB 表按一次八个字节推进。独立的块仍逐一校验。
const crc = new Uint32Array(2048);
for (let n = 0; n < 256; n++) {
    let value = n;
    for (let pos = n; pos < crc.length; pos += 256) {
        for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? polynomial : 0);
        crc[pos] = value;
    }
}
function checksum(view: DataView, start: number, end: number, previous = 0): number {
    let state = ~previous, i = start;
    for (; i + 8 <= end; i += 8) {
        const x = state ^ view.getUint32(i, true), y = view.getUint32(i + 4, true);
        state = crc[1792 + (x & 255)]! ^ crc[1536 + ((x >>> 8) & 255)]! ^
            crc[1280 + ((x >>> 16) & 255)]! ^ crc[1024 + (x >>> 24)]! ^
            crc[768 + (y & 255)]! ^ crc[512 + ((y >>> 8) & 255)]! ^
            crc[256 + ((y >>> 16) & 255)]! ^ crc[y >>> 24]!;
    }
    for (; i < end; i++) state = (state >>> 8) ^ crc[(view.getUint8(i) ^ state) & 255]!;
    return ~state >>> 0;
}

// ZIP 校验整张 PNG，PNG 块只校验「类型 + 内容」。拼接时补上两侧各 4 字节的长度和校验值，
// 中间直接合并刚验证过的 CRC，不为备份再读一次大图。参照 zlib 的 crc32_combine。
const shifts: Uint32Array[] = [];
const word = new DataView(new ArrayBuffer(4));
function applyShift(columns: Uint32Array, value: number) {
    let result = 0;
    for (let i = 0; value; value >>>= 1, i++) if (value & 1) result ^= columns[i]!;
    return result >>> 0;
}
function appendChunk(previous: number, size: number, sum: number) {
    word.setUint32(0, size);
    let prefix = checksum(word, 0, 4, previous);
    // 第 i 张表推进 2^i 个字节。只有备份才按需生成，32 MiB 输入上限下共用不到 4 KiB。
    for (let n = size + 4, i = 0; n; n >>>= 1, i++) {
        if (i === shifts.length) {
            const last = shifts[i - 1];
            shifts.push(last ? last.map(bit => applyShift(last, bit)) :
                Uint32Array.from({ length: 32 }, (_, j) => ((1 << j) >>> 8) ^ crc[(1 << j) & 255]!));
        }
        if (n & 1) prefix = applyShift(shifts[i]!, prefix);
    }
    word.setUint32(0, sum);
    return checksum(word, 0, 4, prefix ^ sum);
}

export function isPng(bytes: Uint8Array): boolean {
    return header.every((n, i) => bytes[i] === n);
}

export function checkDimensions(w: number, h: number) {
    if (!Number.isInteger(w) || !Number.isInteger(h) ||
        w < 1 || h < 1 || w > 12288 || h > 12288 || w * h > maxPixels) throw new Error('dimensions');
}

// JPEG 的 APP 段可能很长，只跳到下一段读取标记。WebP 三种首块都把尺寸放在前 30 字节内。
export async function photoFormat(blob: Blob): Promise<ImageFormat> {
    if (blob.size > inputLimit) throw new Error('tooLarge');
    const windowAt = async (start: number) => new DataView(await blob.slice(start, start + 4096).arrayBuffer());
    let view = await windowAt(0);
    if (isPng(new Uint8Array(view.buffer))) {
        if (view.byteLength < 33) throw new Error('badPng');
        checkDimensions(view.getUint32(16), view.getUint32(20));
        return 'png';
    }
    if (view.byteLength >= 12 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
        if (view.byteLength < 25 || view.getUint32(4, true) + 8 > blob.size) throw new Error('badPng');
        const chunk = view.getUint32(12);
        if (chunk === 0x5650384c && view.getUint8(20) === 0x2f) { // VP8L
            const bits = view.getUint32(21, true);
            checkDimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
        } else if (chunk === 0x56503858 && view.byteLength >= 30) { // VP8X
            const read24 = (i: number) => view.getUint16(i, true) + (view.getUint8(i + 2) << 16);
            checkDimensions(1 + read24(24), 1 + read24(27));
        } else if (chunk === 0x56503820 && view.byteLength >= 30 &&
                   view.getUint8(23) === 0x9d && view.getUint16(24) === 0x012a) { // VP8
            checkDimensions(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
        } else throw new Error('badPng');
        return 'webp';
    }
    if (view.byteLength < 3 || view.getUint16(0) !== 0xffd8 || view.getUint8(2) !== 0xff) throw new Error('photoType');
    let offset = 2, base = 0;
    for (let markers = 0; markers < 8192 && offset + 9 <= blob.size;) {
        if (offset - base + 9 > view.byteLength) {
            base = offset;
            view = await windowAt(base);
        }
        const p = offset - base;
        if (view.getUint8(p) !== 255) break;
        const code = view.getUint8(p + 1);
        if (code === 255) {
            // 填充字节可能跨窗口。保留末尾的 FF 给下一个标记，不占用段数上限。
            let last = p + 1;
            while (last + 1 < view.byteLength && view.getUint8(last + 1) === 255) last++;
            offset = base + last;
            continue;
        }
        markers++;
        if (code === 1 || (code >= 0xd0 && code <= 0xd7)) { offset += 2; continue; }
        if (code === 0 || code === 0xd9 || code === 0xda || code === 0xd8) break;
        const length = view.getUint16(p + 2);
        if (length < 2 || offset + 2 + length > blob.size) break;
        if (code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc) {
            if (length < 8) break;
            checkDimensions(view.getUint16(p + 7), view.getUint16(p + 5));
            return 'jpg';
        }
        offset += 2 + length;
    }
    throw new Error('badPng');
}

export async function checkPhoto(blob: Blob): Promise<'png' | 'photo'> {
    return (await photoFormat(blob)) === 'png' ? 'png' : 'photo';
}

const encoder = new TextEncoder();
const alphabet = encoder.encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/');

function writeBase64(bytes: Uint8Array, output: Uint8Array, pos: number) {
    const native = (bytes as Uint8Array & { toBase64?(): string }).toBase64;
    if (native) {
        // 每段为三字节的整倍数，只有末段需要补齐。
        for (let i = 0; i < bytes.length; i += 12288, pos += 16384) {
            encoder.encodeInto(native.call(bytes.subarray(i, i + 12288)), output.subarray(pos));
        }
        return;
    }
    // 旧浏览器也直接写入目标块，省去逐段构造二进制字符串和再复制 Base64 的开销。
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
        const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
        output[pos++] = alphabet[n >>> 18]!;
        output[pos++] = alphabet[(n >>> 12) & 63]!;
        output[pos++] = alphabet[(n >>> 6) & 63]!;
        output[pos++] = alphabet[n & 63]!;
    }
    if (i < bytes.length) {
        const two = i + 1 < bytes.length;
        const n = (bytes[i]! << 8) | (two ? bytes[i + 1]! : 0);
        output[pos++] = alphabet[n >>> 10]!;
        output[pos++] = alphabet[(n >>> 4) & 63]!;
        output[pos++] = two ? alphabet[(n & 15) << 2]! : 61; // =
        output[pos] = 61;
    }
}

function packet(person: Profile, book?: Book, frame?: BackupFrame): Uint8Array<ArrayBuffer> {
    const json = encoder.encode(JSON.stringify(forCharacter(person, book, frame)));
    if (json.length > maxEncoded * 0.75) throw new Error('tooMuchText');
    const output = new Uint8Array(18 + 4 * Math.ceil(json.length / 3));
    output.set([116, 69, 88, 116, 99, 104, 97, 114, 97, 0], 4); // tEXt + chara + NUL
    writeBase64(json, output, 14);
    const view = new DataView(output.buffer);
    view.setUint32(0, output.length - 12);
    view.setUint32(output.length - 4, checksum(view, 4, output.length - 4));
    return output;
}

function binaryBytes(text: string) {
    const modern = Uint8Array as typeof Uint8Array & { fromBase64?(source: string): Uint8Array<ArrayBuffer> };
    if (modern.fromBase64) return modern.fromBase64(text);
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let k = 0; k < binary.length; k++) bytes[k] = binary.charCodeAt(k);
    return bytes;
}

function decode(payload: Uint8Array) {
    let obj: unknown;
    try {
        obj = JSON.parse(utf8.decode(binaryBytes(letters.decode(payload))));
    } catch { throw new Error('badText'); }
    return extract(obj);
}

// iCCP 决定了原始像素的颜色。直接复用 IDAT 时必须一同保留，不能把原配置再套到画布转换后的像素上。
const keep = new Set(['IHDR', 'PLTE', 'sRGB', 'iCCP', 'gAMA', 'cHRM', 'tRNS', 'sBIT', 'IDAT']);
type Block = Uint8Array<ArrayBuffer>;
type Range = [number, number];
type Layout = {
    spans: Range[]; bytes: number; card: Range | undefined; paired: boolean; resize: ImageBitmapOptions | undefined;
    pixels: Range[]; rowBytes: number;
    width: number; height: number; hasExif: boolean; hasIcc: boolean; needsSrgb: boolean;
    prefixCrc: number | undefined; endCrc: number;
};

// 只在两轴都能精确整除时交给解码器缩放。其他比例沿用画布采样，避免透明边缘和纹理变化。
function resizeHint(w: number, h: number): ImageBitmapOptions | undefined {
    checkDimensions(w, h);
    const by = Math.max(w, h) / 1024;
    if ((by === 2 || by === 4 || by === 8) && w % by === 0 && h % by === 0) {
        return { resizeWidth: w / by, resizeHeight: h / by, resizeQuality: 'low' };
    }
    return undefined;
}

// 内存和流式读取共用同一个校验器。只保存区间及跨块的短头部，不积攒像素。
function* scan(total: number, archive: boolean): Generator<void, Layout, Block> {
    if (total > inputLimit) throw new Error('tooLarge');
    const scratch = new Uint8Array(8 + 13); // 块头及完整的 IHDR
    const head = new DataView(scratch.buffer);
    let block: Block = yield;
    let pos = 0;
    function* take(length: number, at = 0): Generator<void, void, Block> {
        while (length > 0) {
            if (pos === block.length) { block = yield; pos = 0; }
            const n = Math.min(length, block.length - pos);
            scratch.set(block.subarray(pos, pos + n), at);
            pos += n;
            at += n;
            length -= n;
        }
    }
    yield* take(8);
    if (!isPng(scratch)) throw new Error('badPng');
    let prefixCrc = archive ? checksum(head, 0, 8) : undefined;
    let width = 0, height = 0, hasExif = false, hasIcc = false, customGamma = false, srgb = false;
    const spans: Range[] = [], pixels: Range[] = [];
    const slots = new Map<string, Range>();
    let resize: ImageBitmapOptions | undefined;
    let offset = 8, sections = 0, rowBytes = 0, keptFrom = 0, bytes = 0;
    while (offset + 12 <= total) {
        // 在满 8192 块的图片里写卡时会新增一个 tEXt。只为已识别的卡片数据预留这一个位置。
        if (++sections > 8192 + (slots.size ? 1 : 0)) throw new Error('badPng');
        yield* take(8);
        const size = head.getUint32(0);
        const begin = offset + 8, end = begin + size;
        if (end + 4 > total) throw new Error('badPng');
        const type = letters.decode(scratch.subarray(4, 8));
        const prefix = type === 'IHDR' ? Math.min(size, 13) : type === 'tEXt' ? Math.min(size, 6) :
            type === 'gAMA' && size === 4 ? 4 : 0;
        if (prefix) yield* take(prefix, 8);
        let sum = checksum(head, 4, 8 + prefix);
        for (let left = size - prefix; left > 0;) {
            if (pos === block.length) { block = yield; pos = 0; }
            const n = Math.min(left, block.length - pos);
            sum = checksum(new DataView(block.buffer, block.byteOffset, block.length), pos, pos + n, sum);
            pos += n;
            left -= n;
        }
        yield* take(4);
        if (sum !== head.getUint32(0)) throw new Error('badCrc');
        if (sections === 1 && type !== 'IHDR') throw new Error('badPng');
        if (type === 'IHDR') {
            if (sections !== 1 || size !== 13) throw new Error('badPng');
            width = head.getUint32(8);
            height = head.getUint32(12);
            resize = resizeHint(width, height);
            // 普通灰度、RGB、灰度加透明和 RGBA 都能逐行核对。调色板和交错图交给原生解码器。
            const bits = head.getUint8(16), color = head.getUint8(17);
            const channels = [1, 0, 3, 0, 2, 0, 4][color];
            if (channels && !head.getUint16(18) && !head.getUint8(20) &&
                (bits === 8 || bits === 16 || (color === 0 && [1, 2, 4].includes(bits)))) {
                rowBytes = 1 + Math.ceil(width * channels * bits / 8);
            }
        }
        if (type === 'tEXt') {
            const keyword = scratch.subarray(8, 8 + prefix);
            const cut = keyword.indexOf(0);
            if (cut > 0) {
                const key = letters.decode(keyword.subarray(0, cut)).toLowerCase();
                if (key === 'chara' || key === 'ccv3') {
                    if (slots.has(key)) throw new Error('duplicate');
                    slots.set(key, [begin + cut + 1, end]);
                }
            }
        }
        if (type === 'eXIf') hasExif = true;
        if (type === 'iCCP') hasIcc = true;
        if (type === 'sRGB' && size === 1) srgb = true;
        // PNG 的 sRGB 声明优先于 gAMA。标准值 45455 可以沿用原像素。
        if (type === 'gAMA' && prefix && head.getUint32(8) !== 45455) customGamma = true;
        if (type === 'IDAT' && size) pixels.push([begin, end]);
        if (keep.has(type)) {
            if (prefixCrc !== undefined) prefixCrc = appendChunk(prefixCrc, size, sum);
        } else {
            if (keptFrom < offset) {
                spans.push([keptFrom, offset]);
                bytes += offset - keptFrom;
            }
            keptFrom = end + 4;
        }
        if (type === 'IEND') {
            if (size || !pixels.length || end + 4 !== total) throw new Error('badPng');
            return { spans, bytes, pixels, rowBytes, width, height, hasExif, hasIcc, needsSrgb: hasIcc || (customGamma && !srgb),
                resize, card: slots.get('ccv3') ?? slots.get('chara'), paired: slots.size === 2,
                prefixCrc, endCrc: sum };
        }
        offset = end + 4;
    }
    throw new Error('badPng');
}

// 块校验正确不等于能解压。限制每次送入的压缩字节，逐段检查滤镜和总长度，不保留整张解码图。
async function verifyRows(data: Blob | Block, { pixels, rowBytes, height }: Layout) {
    let index = 0, offset = pixels[0]![0], decoded = 0, filter = 0;
    const expected = rowBytes * height;
    const last = pixels[pixels.length - 1]![1];
    const input = new ReadableStream<Block>({
        async pull(controller) {
            const start = offset, limit = Math.min(start + 256 * 1024, last);
            const bytes = data instanceof Uint8Array ? data.subarray(start, limit) :
                new Uint8Array(await data.slice(start, limit).arrayBuffer());
            if (bytes.length !== limit - start) throw new Error('badPng');
            // IDAT 可能碎成上千块。先把本窗口的压缩字节拼好，避免给解压器派成千上万个微任务。
            // 文件切片是独立的临时数据，可以原地前移。内存输入还要用于生成 PNG，跨块时另开工作区。
            const packed = data instanceof Uint8Array && pixels[index]![1] < limit ? new Uint8Array(bytes.length) : bytes;
            let size = 0;
            while (offset < limit) {
                const end = Math.min(limit, pixels[index]![1]);
                if (bytes !== packed || size !== offset - start) packed.set(bytes.subarray(offset - start, end - start), size);
                size += end - offset;
                offset = end;
                if (end === pixels[index]![1]) offset = pixels[++index]?.[0] ?? last;
            }
            for (let i = 0; i < size; i += 16384) controller.enqueue(packed.subarray(i, Math.min(size, i + 16384)));
            if (offset === last) controller.close();
        },
    });
    await input.pipeThrough(new DecompressionStream('deflate')).pipeTo(new WritableStream({
        write(block) {
            const end = decoded + block.length;
            if (end > expected) throw new Error('badPng');
            for (; filter < end; filter += rowBytes) {
                if (block[filter - decoded]! > 4) throw new Error('badPng');
            }
            decoded = end;
        },
    })).catch(() => { throw new Error('badPng'); });
    if (decoded !== expected) throw new Error('badPng');
}

// 批量备份只缓存写卡和尺寸核对函数。保留下方两处分支调用，避免压缩器内联后又让闭包留住验图用的原始字节。
function cardWriter({ bytes, width, height, prefixCrc, endCrc }: Layout, pictures: BlobPart[], tail: BlobPart) {
    const matches = (frame: Pick<BackupFrame, 'width' | 'height'>) => frame.width === width && frame.height === height;
    function save(profile: Profile, book?: Book, frame?: BackupFrame): Output {
        if (frame && !matches(frame)) throw new Error('artMissing');
        const data = packet(profile, book, frame);
        if (bytes + data.length + 12 > inputLimit) throw new Error('tooLarge');
        const png = new Blob([...pictures, data, tail], { type: 'image/png' });
        if (prefixCrc === undefined) return { png };
        const sum = new DataView(data.buffer).getUint32(data.length - 4);
        const withCard = appendChunk(prefixCrc, data.length - 12, sum);
        return { png, crc32: appendChunk(withCard, 0, endCrc) };
    }
    function image(profile?: Profile, book?: Book, frame?: BackupFrame) {
        return profile ? save(profile, book, frame).png : new Blob([...pictures, tail], { type: 'image/png' });
    }
    return { matches, save, image };
}

function compose(layout: Layout, source: Block | Blob, input = source) {
    const total = source instanceof Uint8Array ? source.length : source.size;
    // 只用刚从同一 Blob 读出的字节。净图不超过原文件的四分之一时，复制一次供副本共享。
    const detach = source instanceof Blob && input instanceof Uint8Array && (layout.bytes + 12) * 4 <= total;
    const data = detach ? input : source;
    const part = (start: number, end: number) => data instanceof Uint8Array ?
        data.subarray(start, end) : data.slice(start, end);
    const pictures = layout.spans.map(([start, end]) => part(start, end));
    const { matches, save, image } = detach
        ? cardWriter(layout, [new Blob(pictures)], input.slice(-12))
        : cardWriter(layout, pictures, part(total - 12, total));
    async function verifyPixels() {
        if (layout.rowBytes && typeof DecompressionStream === 'function') {
            return verifyRows(input, layout);
        }
        const bitmap = await decodeBitmap(image(), { resizeWidth: 1, resizeHeight: 1, resizeQuality: 'pixelated' });
        bitmap.close();
    }
    return { hasExif: layout.hasExif, hasIcc: layout.hasIcc, needsSrgb: layout.needsSrgb, matches, save, image, verifyPixels };
}

function cardRange({ card, paired }: Layout) {
    if (!card) throw new Error('notCard');
    if (card[1] - card[0] > (paired ? maxPaired : maxEncoded)) throw new Error('tooMuchText');
    return card;
}

export function inspectPng(buffer: ArrayBuffer, source?: Blob, archive = false) {
    return inspectBytes(new Uint8Array(buffer), source, archive);
}

function inspectBytes(bytes: Block, source: Blob | undefined, archive: boolean, input: Block | Blob = source ?? bytes) {
    if (source && source.size !== bytes.length) throw new Error('badPng');
    const it = scan(bytes.length, archive);
    it.next();
    const step = it.next(bytes);
    if (!step.done) throw new Error('badPng');
    const layout = step.value;
    return {
        resize: layout.resize,
        ...compose(layout, source ?? bytes, input),
        read() {
            return decode(bytes.subarray(...cardRange(layout)));
        },
    };
}

function pngReader(stream: ReadableStream<Block>) {
    // 支持 BYOB 的浏览器把同一块内存交回来，重复使用它。旧浏览器可用默认流。
    try {
        const reader = stream.getReader({ mode: 'byob' });
        return { reader, buffer: new Uint8Array(512 * 1024) };
    } catch {
        return { reader: stream.getReader(), buffer: undefined };
    }
}

async function scanStream(source: Blob, archive: boolean) {
    const it = scan(source.size, archive);
    it.next();
    const input = pngReader(source.stream());
    try {
        for (;;) {
            const { value, done } = input.buffer ? await input.reader.read(input.buffer) : await input.reader.read();
            if (done) throw new Error('badPng');
            const step = it.next(value);
            if (step.done) return step.value;
            if (input.buffer) input.buffer = new Uint8Array(value.buffer);
        }
    } finally {
        void input.reader.cancel().catch(() => {});
        input.reader.releaseLock();
    }
}

export async function inspectFile(source: Blob, archive = false) {
    const layout = await scanStream(source, archive);
    return {
        resize: layout.resize,
        ...compose(layout, source),
        async read() {
            return decode(new Uint8Array(await source.slice(...cardRange(layout)).arrayBuffer()));
        },
    };
}

const streams = (image: Blob) => image.size >= 8 * 1024 * 1024 && typeof image.stream === 'function';

export async function readPng(image: Blob, job: Job) {
    if (image.size > inputLimit) throw new Error('tooLarge');
    const archive = job.kind === 'save' && !!job.archive;
    if (streams(image)) return inspectFile(image, archive);
    const buffer = await image.arrayBuffer();
    const view = new DataView(buffer);
    // 小头像会留在草稿里。压缩大图和直接导出时才借用原文件的分片。
    const large = buffer.byteLength >= 24 && (view.getUint32(16) > 1024 || view.getUint32(20) > 1024);
    const borrow = large || (job.kind !== 'open' && job.kind !== 'photo');
    // 这份字节刚从 image 读出，可以直接核对像素。外部另传 Blob 时，仍从实际要写入的 Blob 核对。
    const bytes = new Uint8Array(buffer);
    return inspectBytes(bytes, borrow ? image : undefined, archive, bytes);
}

async function decodeBitmap(blob: Blob, resize?: ImageBitmapOptions) {
    if (resize) {
        try { return await createImageBitmap(blob, resize); }
        catch (error) {
            if (!(error instanceof TypeError || (error instanceof Error && error.name === 'NotSupportedError'))) {
                throw new Error('badPng');
            }
        }
    }
    return createImageBitmap(blob).catch(() => { throw new Error('badPng'); });
}

type PhotoJob = Job & { kind: 'prepare' | 'crop' | 'save' };
type Paint = { kind: 'prepare' | 'save' } | Pick<Extract<Job, { kind: 'crop' }>, 'kind' | 'crop' | 'nativeFrame'>;

function draw(bitmap: ImageBitmap, job?: Paint) {
    const crop = job?.kind === 'crop' ? job.crop : undefined;
    const edge = crop ? 512 : job?.kind === 'save' ? Infinity : 1024;
    const w = crop?.size ?? bitmap.width, h = crop?.size ?? bitmap.height;
    const ratio = Math.min(1, edge / Math.max(w, h));
    const width = Math.max(1, Math.round(w * ratio)), height = Math.max(1, Math.round(h * ratio));
    const pad = job?.kind === 'crop' && job.nativeFrame ? Math.ceil(height / 4) : 0;
    const canvas = new OffscreenCanvas(width, height + pad * 2);
    const paint = canvas.getContext('2d', { colorSpace: 'srgb' });
    if (!paint) throw new Error('badPng');
    if (job && ratio < 1) paint.imageSmoothingQuality = 'high';
    if (crop) paint.drawImage(bitmap, crop.x, crop.y, w, h, 0, pad, width, height);
    else paint.drawImage(bitmap, 0, 0, width, height);
    if (pad && 'filter' in paint) {
        // 原生 2:3 缩略图再居中显示成正方形。仅用框内像素柔化上下留边，竖版主题也不会看到框外画面。
        const blur = Math.max(1, Math.ceil(width / 20)), bleed = 3 * blur;
        paint.beginPath();
        paint.rect(0, 0, width, pad);
        paint.rect(0, pad + height, width, pad);
        paint.clip();
        paint.filter = 'blur(' + blur + 'px)';
        paint.drawImage(canvas, 0, pad, width, height, -bleed, -bleed, width + 2 * bleed, canvas.height + 2 * bleed);
    }
    return canvas;
}

async function encodePng(canvas: OffscreenCanvas) {
    // 浏览器的 EncodingError 文案不固定。与解码失败一样交给备份逐级尝试封面、头像。
    let png: Blob;
    try { png = await canvas.convertToBlob({ type: 'image/png' }); }
    catch { throw new Error('badPng'); }
    if (!png?.size) throw new Error('badPng');
    if (png.size > inputLimit) throw new Error('tooLarge');
    return png;
}

const thumbEdge = 420;
function drawThumb(bitmap: ImageBitmap) {
    const ratio = Math.min(1, thumbEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * ratio));
    const height = Math.max(1, Math.round(bitmap.height * ratio));
    const canvas = new OffscreenCanvas(width, height);
    const paint = canvas.getContext('2d', { colorSpace: 'srgb' });
    if (!paint) return;
    if (ratio < 1) paint.imageSmoothingQuality = 'high';
    paint.drawImage(bitmap, 0, 0, width, height);
    return canvas;
}

// 网格缩略图只用于快速浏览；浏览器不支持 WebP 编码或转出反而更大时静默跳过，保留原封面兜底。
async function encodeThumb(canvas: OffscreenCanvas, originalSize: number, resized: boolean) {
    try {
        const thumb = await canvas.convertToBlob({ type: 'image/webp', quality: 0.84 });
        if (!thumb?.size || thumb.type !== 'image/webp' || thumb.size > inputLimit) return;
        if (!resized && thumb.size >= originalSize) return;
        return thumb;
    } catch {
        return;
    }
}

// 预览和框选都基于解码器已转正的原图。选框按原图像素传递，头像只重采样一次。
export async function renderPhoto(job: PhotoJob, format: ImageFormat): Promise<Output> {
    const crop = job.kind === 'crop' ? job.crop : undefined;
    if (job.kind === 'crop' && (!crop || !Number.isInteger(crop.x) || !Number.isInteger(crop.y) ||
        !Number.isInteger(crop.size) || crop.size < 1 || crop.x < 0 || crop.y < 0)) throw new Error('dimensions');
    const bitmap = await decodeBitmap(job.image, { imageOrientation: 'from-image' });
    const { width, height } = bitmap;
    const resizedThumb = Math.max(width, height) > thumbEdge;
    let canvas: OffscreenCanvas;
    let thumbCanvas: OffscreenCanvas | undefined;
    try {
        checkDimensions(width, height);
        if (crop && (crop.x + crop.size > width || crop.y + crop.size > height)) throw new Error('dimensions');
        canvas = draw(bitmap, job);
        if (job.kind === 'prepare' && (resizedThumb || (format !== 'webp' && job.image.size > 128 * 1024))) {
            thumbCanvas = drawThumb(bitmap);
        }
    } finally { bitmap.close(); }
    const png = await encodePng(canvas);
    if (job.kind !== 'prepare') return { png };
    const thumb = thumbCanvas ? await encodeThumb(thumbCanvas, job.image.size, resizedThumb) : undefined;
    return { png, ...(thumb && { thumb }), width, height, format };
}

export async function compact(blob: Blob, preserve: boolean, resize?: ImageBitmapOptions): Promise<Blob> {
    // 解码前检查文件头，解码完成后仍校验实际像素。忽略缩放参数的浏览器也会走画布缩放。
    const bitmap = await decodeBitmap(blob, resize);
    let canvas: OffscreenCanvas;
    try {
        checkDimensions(bitmap.width, bitmap.height);
        if (preserve && !resize && Math.max(bitmap.width, bitmap.height) <= 1024 && blob.size <= portraitLimit) return blob;
        canvas = draw(bitmap);
    } finally { bitmap.close(); }
    // 编码时不再占用原始大位图。
    return encodePng(canvas);
}

type Chunks = ReturnType<typeof inspectPng> | Awaited<ReturnType<typeof inspectFile>>;

// 丢弃 eXIf 前先让解码器转正，包括成品卡和原生头像。镜像或旋转 180° 时不能靠宽高判断。
export function needsOrientation(job: Job, chunks: Chunks) {
    return chunks.hasExif && (job.kind === 'open' || job.kind === 'photo' || job.kind === 'save');
}

async function snapshot(png: Blob) {
    return new Blob([await png.arrayBuffer()], { type: 'image/png' });
}

// 首次导出与共用同一立绘的副本都要脱离大文件，否则一张几百字节的小卡也会拖住原图。
export async function detachCard(result: Output, image: Blob, streamed = streams(image)) {
    const { png } = result;
    if (streamed && png.size <= portraitLimit && png.size * 4 <= image.size) result.png = await snapshot(png);
    return result;
}

// 备份坐标基于看到的原图。用同一张转正后的位图生成头像、预览和网格缩略图，只在有 EXIF 时重建完整原件。
async function restoreArtwork(input: Blob, frame: BackupFrame, orient: boolean): Promise<Output> {
    const bitmap = await decodeBitmap(input, { imageOrientation: 'from-image' });
    const matches = frame.width === bitmap.width && frame.height === bitmap.height;
    const resizedThumb = Math.max(frame.width, frame.height) > thumbEdge;
    let portrait: OffscreenCanvas, full: OffscreenCanvas | undefined, cover: OffscreenCanvas | undefined, thumbCanvas: OffscreenCanvas | undefined;
    try {
        checkDimensions(bitmap.width, bitmap.height);
        if (matches) {
            portrait = draw(bitmap, { kind: 'crop', crop: frame.crop, nativeFrame: true });
            if (orient) full = draw(bitmap, { kind: 'save' });
            if (Math.max(frame.width, frame.height) > 1024 || (!orient && input.size > portraitLimit)) cover = draw(bitmap);
            if (resizedThumb || input.size > 128 * 1024) thumbCanvas = drawThumb(bitmap);
        } else portrait = draw(bitmap);
    } finally { bitmap.close(); }
    const png = await encodePng(portrait);
    if (!matches) return { png };
    const image = full ? await encodePng(full) : input;
    const preview = cover ? await encodePng(cover) : image;
    const thumb = thumbCanvas ? await encodeThumb(thumbCanvas, image.size, resizedThumb) : undefined;
    return { png, artwork: { ...frame, image, preview, ...(thumb && { thumb }) } };
}

export async function finishPng(job: Job, chunks: Chunks, streamed = streams(job.image)): Promise<Output> {
    const orient = needsOrientation(job, chunks);
    if (job.kind === 'save') {
        if (orient) {
            const { png } = await renderPhoto(job, 'png');
            chunks = await readPng(png, job);
            streamed = false;
        }
        // 小 PNG 可能没有经过 Worker 的格式检查。尺寸以转正后的画面为准。
        if (job.expectedSize && (job.expectedSize.format !== 'png' || !chunks.matches(job.expectedSize))) throw new Error('artMissing');
        const result = chunks.save(job.person, job.book, job.archive?.frame);
        // 尺寸、文本和成品大小都通过了才验像素。转正时已解码过的原图不用再读。
        if (!orient) await chunks.verifyPixels();
        return detachCard(result, job.image, streamed);
    }
    const card = job.kind === 'open' ? await chunks.read() : undefined;
    // 完整源文件仅交给解码器，不能把其中的 EXIF、旧卡片或备注放进草稿。
    const input = orient ? job.image : chunks.image();
    if (card?.backupFrame) {
        if (orient || chunks.matches(card.backupFrame)) {
            const clean = !orient && streamed && input.size <= portraitLimit ? await snapshot(input) : input;
            const restored = await restoreArtwork(clean, card.backupFrame, orient);
            if (!restored.artwork) delete card.backupFrame;
            return { card, ...restored };
        }
        delete card.backupFrame;
    }
    // 方向可能交换两轴，不能拿编码尺寸指定缩放。酒馆会丢弃 ICC 和 gAMA，头像先转成 sRGB。
    const hint = orient ? { imageOrientation: 'from-image' as const } : chunks.resize;
    let png = await compact(input, !orient && !chunks.needsSrgb, hint);
    // 小头像的切片可能拖住整张大卡，来自本机文件或角色列表的草稿都需要独立快照。
    if (streamed && png === input) png = await snapshot(png);
    return card ? { card, png } : { png };
}
