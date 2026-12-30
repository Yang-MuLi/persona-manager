import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { png, tag } from './fixtures.mjs';
import { fileLabel } from '../dist/profile.js';
import { PngArchive } from '../dist/zip.js';

const bytes = png([tag('chara', { name: '示例', description: 'PNG card' })]);
const file = new Blob([bytes], { type: 'image/png' });
const checksum = crc32(bytes);

// Read the central directory independently and follow its offsets back to each local file.
async function inspect(archive) {
    const blob = archive.finish();
    assert.equal(blob.type, 'application/zip');
    const zip = Buffer.from(await blob.arrayBuffer());
    const u16 = i => zip.readUInt16LE(i);
    const u32 = i => zip.readUInt32LE(i);
    const end = zip.length - 22;
    assert.equal(u32(end), 0x06054b50);
    assert.equal(u32(end + 4), 0);
    assert.equal(u16(end + 20), 0);
    const count = u16(end + 10);
    assert.equal(u16(end + 8), count);
    const directory = u32(end + 16);
    assert.equal(directory + u32(end + 12), end);
    const entries = [];
    let local = 0, record = directory;
    for (let i = 0; i < count; i++) {
        assert.equal(u32(record), 0x02014b50);
        assert.equal(u32(record + 42), local);
        assert.equal(u16(record + 40), 0o100644);
        assert.equal(u32(local), 0x04034b50);
        assert.deepEqual(zip.subarray(local + 4, local + 30), zip.subarray(record + 6, record + 32));
        assert.equal(u16(local + 6), 0x800);
        assert.equal(u16(local + 8), 0);
        const length = u32(local + 18);
        assert.equal(u32(local + 22), length);
        const nameSize = u16(local + 26);
        assert.ok(nameSize > 4 && nameSize <= 255);
        assert.equal(u16(local + 28) + u16(record + 32), 0);
        const start = local + 30 + nameSize;
        const raw = zip.subarray(local + 30, start);
        const name = new TextDecoder('utf-8', { fatal: true }).decode(raw);
        assert.deepEqual(zip.subarray(record + 46, record + 46 + nameSize), raw);
        const data = zip.subarray(start, start + length);
        assert.equal(crc32(data), u32(local + 14));
        entries.push({ name, data, time: u16(local + 10), date: u16(local + 12) });
        local = start + length;
        record += 46 + nameSize;
    }
    assert.equal(local, directory);
    assert.equal(record, end);
    return entries;
}

test('ZIP stores exact PNGs by reference and writes portable UTF-8 names, CRCs and timestamps', async () => {
    const archive = new PngArchive(new Date(2026, 10, 3, 9, 5, 7));
    const second = png([tag('ccv3', { name: 'Other' })], 12);
    class Opaque extends Blob {
        arrayBuffer() { throw Error('unexpected copy'); }
        stream() { throw Error('unexpected stream'); }
        text() { throw Error('unexpected text'); }
    }
    archive.add('立绘 🎐.png', new Opaque([bytes]), checksum);
    archive.add('Profile.png', new Opaque([second]), crc32(second));
    const entries = await inspect(archive);
    assert.deepEqual(entries.map(e => e.name), ['立绘 🎐.png', 'Profile.png']);
    assert.deepEqual(entries.map(e => e.data), [bytes, second]);
    for (const e of entries) {
        assert.equal(e.time, (9 << 11) | (5 << 5) | 3);
        assert.equal(e.date, (46 << 9) | (11 << 5) | 3);
    }
    assert.equal(archive.finish(), archive.finish());
    assert.throws(() => archive.add('late.png', file, checksum), { message: 'archiveLimit' });
});

test('ZIP preserves every directory offset across many short, long and duplicate UTF-8 names', async () => {
    const archive = new PngArchive();
    const assigned = [];
    for (let i = 0; i < 1200; i++) {
        if (i % 37 === 0) assert.throws(() => archive.add('字'.repeat(84) + '.png', file, checksum), { message: 'archiveLimit' });
        const name = i % 3 ? '同名 🎐.png' : '字'.repeat(81) + String(i).padStart(8, '0') + '.png';
        assigned.push(archive.add(name, file, checksum));
    }
    const entries = await inspect(archive);
    assert.deepEqual(entries.map(e => e.name), assigned);
    assert.ok(entries.every(e => e.data.equals(bytes)));
    assert.equal(archive.finish(), archive.finish());
});

test('ZIP duplicate names account for NFC, case and explicit user suffixes', async () => {
    const archive = new PngArchive();
    const assigned = [];
    for (const name of ['Cafe\u0301.png', 'Café (2).png', 'CAFÉ.png', 'café.PNG', 'café (2).png', '同名.png', '同名.png']) {
        assigned.push(archive.add(name, file, checksum));
    }
    assert.deepEqual((await inspect(archive)).map(e => e.name), assigned);
    assert.deepEqual(assigned, [
        'Café.png', 'Café (2).png', 'CAFÉ (3).png', 'café (4).PNG', 'café (2) (2).png', '同名.png', '同名 (2).png',
    ]);
});

test('dot and whitespace names use a safe fallback before ZIP validation', async () => {
    const archive = new PngArchive();
    const blanks = [' ', '\u00a0', '\u3000', '\u2007', '\u202f', '\ufeff', '\u2002.\u2009'];
    for (const blank of blanks) {
        const label = fileLabel('...' + blank + '...');
        assert.equal(label, 'Persona Manager.png');
        archive.add(label, file, checksum);
    }
    assert.deepEqual((await inspect(archive)).map(e => e.name), blanks.map((_, i) =>
        'Persona Manager' + (i ? ' (' + (i + 1) + ')' : '') + '.png'));
    assert.equal(fileLabel('..　.夏　风. ..'), '夏　风.png');
    assert.equal(fileLabel('.　. CON . .'), '_CON.png');
});

test('ZIP rejects unsafe names, empty data and invalid checksums without consuming names', async () => {
    const archive = new PngArchive();
    const invalid = { message: 'badPng' };
    for (const name of [null, '', '.png', '..png', ' .png', '\u3000.png', '\u00a0.png', 'a', 'a.jpg', 'a.png.exe', '/a.png', 'x/y.png',
        '..\\x.png', 'C:drive.png', 'a\x00.png', 'a\u202e.png', 'a\ud800.png', 'NUL.txt.png', 'CON.png', 'Lpt¹.png']) {
        assert.throws(() => archive.add(name, file, checksum), invalid);
    }
    for (const crc of [-1, 0x100000000, 0.5, Infinity, NaN, undefined, '0']) {
        assert.throws(() => archive.add('Test.png', file, crc), invalid);
    }
    assert.throws(() => archive.add('Test.png', new Blob(), checksum), invalid);
    assert.throws(() => archive.finish(), { message: 'emptyBackup' });
    archive.add('Test.png', file, checksum);
    assert.equal((await inspect(archive))[0].name, 'Test.png');
});

test('ZIP32 guards filename bytes, central directory growth and the final 22 bytes before committing', async () => {
    const archive = new PngArchive();
    const overflow = { message: 'archiveLimit' };
    const name = '字'.repeat(83) + 'ab.png';
    archive.add(name, file, checksum);
    assert.throws(() => archive.add(name, file, checksum), overflow);
    assert.throws(() => archive.add('a'.repeat(252) + '.png', file, checksum), overflow);
    assert.throws(() => archive.add('字'.repeat(84) + '.png', file, checksum), overflow);
    // Report a synthetic length so no 4 GiB buffer is allocated. Even one byte over the limit must fail.
    const headers = (30 + 46) * 2 + (255 + 5) * 2 + 22;
    for (const size of [0xffffffff, 0xffffffff - headers - file.size + 1]) {
        const large = Object.defineProperty(new Blob([bytes]), 'size', { value: size });
        assert.throws(() => archive.add('b.png', large, checksum), overflow);
    }
    archive.add('b.png', file, checksum);
    assert.deepEqual((await inspect(archive)).map(e => e.name), [name, 'b.png']);
});

test('ZIP timestamps stay in the supported DOS year range', async () => {
    for (const [year, expected] of [[1972, 1980], [2109, 2107]]) {
        const archive = new PngArchive(new Date(year, 0, 1));
        archive.add('ok.png', file, checksum);
        assert.equal(((await inspect(archive))[0].date >> 9) + 1980, expected);
    }
});
