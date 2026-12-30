// PNG 已经压缩。STORE 只增加文件头、目录与结尾，原图始终用 Blob 引用。
const utf8 = new TextEncoder();
const max32 = 0xffffffff;
const endLength = 22;

function dosTime(date: Date): number {
    const year = date.getFullYear();
    if (!Number.isFinite(year) || year < 1980) return 0x00210000;
    if (year > 2107) return 0xff9fbf7d;
    return ((year - 1980) << 25) | ((date.getMonth() + 1) << 21) | (date.getDate() << 16)
        | (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
}

function stemOf(name: string): string {
    if (typeof name !== 'string' || !/\.png$/i.test(name) ||
        /[\x00-\x1f\x7f-\x9f<>:"/\\|?*\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name)) throw new Error('badPng');
    const stem = name.slice(0, -4).normalize('NFC');
    if (stem.length > 251) throw new Error('archiveLimit');
    if (!stem.trim() || /^\.|[. ]$/.test(stem) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)\d) *(?:\.|$)/i.test(stem.normalize('NFKC'))) {
        throw new Error('badPng');
    }
    return stem;
}

const keyOf = (stem: string) => stem.toLowerCase().toUpperCase().normalize('NFC');

export class PngArchive {
    private readonly stamp: number;
    private readonly parts: BlobPart[] = [];
    private readonly directory: Uint8Array<ArrayBuffer>[] = [];
    private page = new Uint8Array(0);
    private used = 0;
    private count = 0;
    private readonly next = new Map<string, number>();
    private offset = 0;
    private directoryBytes = 0;
    private result?: Blob;

    constructor(stamp = new Date()) { this.stamp = dosTime(stamp); }

    add(name: string, file: Blob, crc32: number): string {
        if (this.result || this.count >= 0xffff || file?.size >= max32) throw new Error('archiveLimit');
        if (!(file instanceof Blob) || !Number.isSafeInteger(file.size) || file.size <= 0 ||
            !Number.isInteger(crc32) || crc32 < 0 || crc32 > max32) throw new Error('badPng');

        // 既记下次用哪个序号，也保留已分配的文件名，避开用户原本就叫「姓名 (2)」的情况。
        const stem = stemOf(name);
        const base = keyOf(stem);
        let number = this.next.get(base) ?? 1;
        let candidate = stem, key = base;
        while (this.next.has(key)) {
            candidate = stem + ' (' + number++ + ')';
            key = keyOf(candidate);
        }
        const filename = candidate + name.slice(-4);
        const encoded = utf8.encode(filename);
        const localLength = 30 + encoded.length, centralLength = 46 + encoded.length;
        const offset = this.offset + localLength + file.size;
        const directoryBytes = this.directoryBytes + centralLength;
        if (encoded.length > 255 || offset + directoryBytes + endLength > max32) throw new Error('archiveLimit');

        const local = new Uint8Array(localLength);
        const header = new DataView(local.buffer);
        header.setUint32(0, 0x04034b50, true);
        header.setUint16(4, 20, true);
        header.setUint16(6, 0x0800, true); // UTF-8，压缩方式和附加字段长度保持 0
        header.setUint32(10, this.stamp, true);
        header.setUint32(14, crc32, true);
        header.setUint32(18, file.size, true);
        header.setUint32(22, file.size, true);
        header.setUint16(26, encoded.length, true);
        local.set(encoded, 30);

        // 数千个小目录项按页写入，避免收尾时为每张卡再创建一个独立的 Blob 片段。
        if (this.used + centralLength > this.page.length) {
            if (this.used) this.directory.push(this.page.subarray(0, this.used));
            this.page = new Uint8Array(this.used ? 16384 : 1024);
            this.used = 0;
        }
        const central = this.page.subarray(this.used, this.used + centralLength);
        const record = new DataView(central.buffer, central.byteOffset, centralLength);
        record.setUint32(0, 0x02014b50, true);
        record.setUint16(4, 0x0314, true);
        central.set(local.subarray(4, 30), 6);
        record.setUint16(40, 0o100644, true);
        record.setUint32(42, this.offset, true);
        central.set(encoded, 46);

        this.parts.push(local, file);
        this.used += centralLength;
        this.count++;
        this.next.set(key, 2);
        if (base !== key) this.next.set(base, number);
        this.offset = offset;
        this.directoryBytes = directoryBytes;
        return filename;
    }

    finish(): Blob {
        if (this.result) return this.result;
        const count = this.count;
        if (!count) throw new Error('emptyBackup');
        const end = new Uint8Array(endLength);
        const view = new DataView(end.buffer);
        view.setUint32(0, 0x06054b50, true);
        view.setUint16(8, count, true);
        view.setUint16(10, count, true);
        view.setUint32(12, this.directoryBytes, true);
        view.setUint32(16, this.offset, true);
        this.result = new Blob([...this.parts, ...this.directory, this.page.subarray(0, this.used), end], { type: 'application/zip' });
        this.parts.length = this.directory.length = 0;
        this.page = new Uint8Array(0);
        this.next.clear();
        return this.result;
    }
}
