import { crc32, deflateSync } from 'node:zlib';

export function chunk(type, data) {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4, 'ascii');
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, bytes.length - 4)), bytes.length - 4);
    return bytes;
}

export function tag(key, value) {
    const text = Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
    return chunk('tEXt', Buffer.from(key + '\0' + text, 'ascii'));
}

export function png(tags = [], size = 4, pixel = () => [9, 87, 180]) {
    const stride = size * 3 + 1;
    const bytes = Buffer.alloc(stride * size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) bytes.set(pixel(x, y), y * stride + 1 + 3 * x);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size);
    ihdr.writeUInt32BE(size, 4);
    ihdr.set([8, 2], 8);
    return Buffer.concat([
        Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(bytes)), ...tags, chunk('IEND', Buffer.alloc(0)),
    ]);
}

export const exact = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
