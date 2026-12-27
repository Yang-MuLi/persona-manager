import { artwork, readArtwork, type Artwork } from './art.js';
import { button, downloadFile, make } from './dom.js';
import { api, hasItem, list, loadPortrait, readBook, stillBound } from './host.js';
import { boundedRead, imageBatch } from './jobs.js';
import type { Label } from './labels.js';
import type { Library } from './library.js';
import type { Book } from './lore.js';
import { fileLabel, type BackupFrame } from './profile.js';
import { PngArchive } from './zip.js';

type Issue = { index: number; name: string; code: Label; reason?: unknown };
type Progress = (index: number, total: number, name: string) => void;

function check(signal: AbortSignal) {
    if (signal.aborted) throw new Error('cancel');
}

// 封面只是出错时的备选。尺寸或原件不可用时，先说明具体受影响的人设，再由用户决定是否下载。
function coverFrame(art: Artwork): BackupFrame {
    const ratio = Math.min(1, 1024 / Math.max(art.width, art.height));
    const scaled = (n: number) => Math.round(n * ratio);
    const width = Math.max(1, scaled(art.width)), height = Math.max(1, scaled(art.height));
    const size = Math.min(width, height, Math.max(1, scaled(art.crop.size)));
    return { width, height, crop: { size, x: Math.min(width - size, scaled(art.crop.x)), y: Math.min(height - size, scaled(art.crop.y)) } };
}

export async function buildBackup(signal: AbortSignal, progress: Progress) {
    check(signal);
    // 按下按钮时读全部已保存人设。不能从当前页、搜索结果、收藏或编辑草稿收集。
    const items = list();
    if (!items.length) throw new Error('emptyBackup');
    if (items.length > 0xffff) throw new Error('archiveLimit');
    const host = api();
    const refs = host.extensionSettings.personaManager?.illustrations ?? null;
    const archive = new PngArchive();
    const batch = imageBatch();
    const issues: Issue[] = [];
    let count = 0;
    // 连续副本常共用图片和世界书。仅缓存上一份，不让整本卡册的原件常驻内存。
    let lastArt: { key: string; image: Blob } | undefined;
    let lastBook: Book | undefined;
    const books = new Set(items.map(item => item.world).filter(Boolean));
    const included = new Map<string, string>();
    const event = host.eventTypes?.WORLDINFO_UPDATED;
    let changed = false;
    const updated = (name?: string) => { if (!name || books.has(name)) changed = true; };
    if (event && books.size) host.eventSource.on(event, updated);
    try {
        for (const [index, item] of items.entries()) {
            check(signal);
            if (changed) throw new Error('backupChanged');
            const { id, user, world } = item;
            const row = { index: index + 1, name: user.name };
            progress(row.index, items.length, user.name);
            const control = new AbortController();
            const cancel = () => control.abort();
            signal.addEventListener('abort', cancel, { once: true });
            const warnings: Label[] = [];
            try {
                if (item.invalid) throw new Error('invalidProfile');
                const result = await boundedRead(control, async local => {
                    check(signal);
                    if (!hasItem(id)) throw new Error('missing');
                    const art = artwork(id, refs);
                    let book: Book | undefined;
                    if (world) {
                        try {
                            if (lastBook?.name !== world) lastBook = await readBook(world, local);
                            book = lastBook;
                        } catch {
                            check(local);
                            warnings.push('backupNoBook');
                        }
                    }
                    check(local);
                    const encode = async (image: Blob, frame?: BackupFrame) => {
                        const attempt = () => batch.save({
                            kind: 'save', image, person: user, fullResolution: !!frame,
                            archive: frame ? { frame } : {}, ...(book ? { book } : {}),
                        }, local);
                        try { return await attempt(); }
                        catch (e) {
                            // 书和正文合计超限时，至少保住原图和完整人设。下载前会逐项告知。
                            if (!book || !(e instanceof Error) || e.message !== 'tooMuchText') throw e;
                            check(local);
                            book = undefined;
                            warnings.push('backupNoBook');
                            return attempt();
                        }
                    };
                    if (art) {
                        for (const reduced of (art.scaled ? [false, true] : [false])) {
                            try {
                                if (!reduced && lastArt?.key !== art.key) {
                                    const image = await readArtwork(art, local);
                                    check(local);
                                    lastArt = { key: art.key, image };
                                }
                                const image = reduced ? await readArtwork(art, local, true) : lastArt!.image;
                                const frame = reduced ? coverFrame(art) : { width: art.width, height: art.height, crop: art.crop };
                                const output = await encode(image, frame);
                                if (reduced) warnings.push('backupReduced');
                                return output;
                            } catch (e) {
                                check(local);
                                if (!(e instanceof Error) ||
                                    !['artMissing', 'tooLarge', 'badPng', 'badCrc', 'dimensions', 'photoType', 'duplicate'].includes(e.message)) throw e;
                            }
                        }
                    }
                    if (refs && Object.hasOwn(refs, id)) warnings.push('backupNoArt');
                    return encode(await loadPortrait(id, local));
                });
                check(signal);
                if (!hasItem(id) || (world && !warnings.includes('backupNoBook') && !stillBound(id, world))) {
                    throw new Error('backupChanged');
                }
                if (result.crc32 === undefined) throw new Error('workerFail');
                archive.add(fileLabel(user.name), result.png, result.crc32);
                if (world && !warnings.includes('backupNoBook')) included.set(id, world);
                count++;
                for (const code of warnings) issues.push({ ...row, code });
            } catch (reason) {
                check(signal);
                if (reason instanceof Error && ['archiveLimit', 'workerFail', 'backupChanged'].includes(reason.message)) throw reason;
                issues.push({ ...row, code: 'backupSkipped', reason });
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        }
        check(signal);
        if (changed) throw new Error('backupChanged');
        // 先前已入包的人设也可能在处理其他图片时被解绑，原生解除绑定不会触发世界书编辑事件。
        if (included.size) {
            const names = new Set(host.getWorldInfoNames());
            for (const [id, world] of included) {
                if (!names.has(world) || !hasItem(id) || host.powerUserSettings.persona_descriptions[id]?.lorebook !== world) {
                    throw new Error('backupChanged');
                }
            }
        }
        return { blob: count ? archive.finish() : null, issues, count, total: items.length };
    } finally {
        batch.close();
        if (event && books.size) host.eventSource.removeListener(event, updated);
    }
}

export async function downloadBackup(s: Library) {
    if (s.abort.signal.aborted) return;
    const pop = s.popup(s.tr('backup'), 'pmx-backup');
    const meter = make('progress');
    meter.setAttribute('aria-label', s.tr('backup'));
    const status = make('div', 'pmx-backup-name');
    status.setAttribute('role', 'status');
    const actions = make('div', 'pmx-line pmx-end pmx-wrap');
    const cancel = button(s.tr('cancel'), () => pop.close());
    actions.append(cancel);
    pop.append(status, meter, actions);
    const control = new AbortController();
    const abort = () => control.abort();
    pop.addEventListener('close', abort, { once: true });
    s.abort.signal.addEventListener('abort', abort, { once: true });
    let reviewing = false;
    try {
        pop.showModal();
        const { count, total, blob, issues } = await buildBackup(control.signal, (index, length, name) => {
            meter.max = length;
            meter.value = index - 1;
            status.textContent = index + ' / ' + length + ' · ' + name;
        });
        if (!pop.open || control.signal.aborted) return;
        const deliver = () => {
            if (!blob || !pop.open || s.abort.signal.aborted) return;
            const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
            try {
                downloadFile(blob, 'personas-' + stamp + (issues.length ? '-partial' : '') + '.zip');
                s.note(s.tr(issues.length ? 'backupPartial' : 'backupReady') + ' · ' + count + ' PNG');
            } catch { s.note(s.tr('failed'), true); }
            pop.close();
        };
        if (!issues.length) { deliver(); return; }

        // 正常路径直接下载。只有资料缺失时才展开清单，避免用户误把残缺包当完整备份。
        meter.remove();
        status.textContent = s.tr('backupIssues') + ' · ' + count + ' / ' + total + ' PNG';
        const details = make('ul', 'pmx-backup-issues');
        for (const { index, name, code, reason } of issues) {
            const error = reason ? ' ' + s.words.readable(reason) : '';
            details.append(make('li', '', '#' + index + ' ' + name + ' · ' + s.tr(code) + error));
        }
        actions.before(details);
        if (blob) actions.append(button(s.tr('backupAvailable'), deliver, 'download', 'pmx-primary'));
        else actions.replaceChildren(button(s.tr('close'), () => pop.close()));
        reviewing = true;
    } finally {
        s.abort.signal.removeEventListener('abort', abort);
        if (!reviewing && pop.open) pop.close();
    }
}
