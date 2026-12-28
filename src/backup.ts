import { artwork, readArtwork, type Artwork } from './art.js';
import { button, downloadFile, make } from './dom.js';
import { api, getItem, list, loadPortrait, readBook, sameNameNumbers, sameProfile, type Item } from './host.js';
import { boundedRead, imageBatch } from './jobs.js';
import type { Label } from './labels.js';
import type { Library } from './library.js';
import type { Book } from './lore.js';
import { fileLabel, type BackupFrame } from './profile.js';
import { PngArchive } from './zip.js';

type Issue = { index: number; name: string; number: string | undefined; title: string; world: string; code: Label; reason?: unknown };
type Progress = (index: number, total: number, name: string) => void;
type Host = ReturnType<typeof api>;

function check(signal: AbortSignal) {
    if (signal.aborted) throw new Error('cancel');
}

// 空引用和失效引用要分开。后者仍然可以用头像备份，但要给出缺少原图的提示。
function source(id: string, host: Host) {
    const refs = host.extensionSettings.personaManager?.illustrations;
    if (refs && Object.hasOwn(refs, id)) return artwork(id, refs) ?? null;
}

function sameArt(a: ReturnType<typeof source>, b: ReturnType<typeof source>) {
    return a === b || !!a && !!b && a.key === b.key && a.format === b.format && a.scaled === b.scaled &&
        a.width === b.width && a.height === b.height && a.crop.x === b.crop.x && a.crop.y === b.crop.y && a.crop.size === b.crop.size;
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
    // 保存取景数值的副本。即使宿主原地修改 crop，也不能把新图配上旧人设。
    const originals = new Map<string, ReturnType<typeof source>>();
    for (const { id } of items) {
        const art = source(id, host);
        originals.set(id, art && { ...art, crop: { ...art.crop } });
    }
    const archive = new PngArchive();
    const batch = imageBatch();
    const issues: Issue[] = [];
    let count = 0;
    // 连续副本常共用图片和世界书。仅缓存上一份，不让整本卡册的原件常驻内存。
    let lastArt: { key: string; format: string; image: Blob } | undefined;
    let lastBook: Book | undefined;
    const books = new Set(items.map(item => item.world).filter(Boolean));
    const included = new Set<string>();
    const event = host.eventTypes?.WORLDINFO_UPDATED;
    const personaEvents = ['PERSONA_UPDATED', 'PERSONA_RENAMED', 'PERSONA_CREATED', 'PERSONA_DELETED']
        .map(key => host.eventTypes?.[key]);
    let changed = false;
    let numbers: Map<string, string> | undefined;
    const updated = (name?: string) => { if (!name || books.has(name)) changed = true; };
    // 原生更新也可能只替换同一路径下的头像。切换当前人设、收藏和锁定不会触发这些事件。
    const edited = (data: unknown) => {
        const id = typeof data === 'string' ? data : (data as { avatarId?: unknown } | null)?.avatarId;
        if (typeof id !== 'string' || originals.has(id)) changed = true;
    };
    // 读取前后先查会影响图文归属的字段，长注释、标签等留到打包结束时统一核对一次。
    const verify = ({ id, user, world }: Item) => {
        const current = api();
        const { personas, persona_descriptions } = current.powerUserSettings;
        const desc = persona_descriptions[id];
        if (changed || !Object.hasOwn(personas, id) || personas[id] !== user.name || (desc?.lorebook ?? '') !== world ||
            (desc?.title ?? '') !== user.title || (desc?.description ?? '') !== user.body || !sameArt(originals.get(id), source(id, current))) {
            throw new Error('backupChanged');
        }
    };
    if (event && books.size) host.eventSource.on(event, updated);
    for (const key of personaEvents) if (key) host.eventSource.on(key, edited);
    try {
        for (const [index, item] of items.entries()) {
            check(signal);
            if (changed) throw new Error('backupChanged');
            const { id, user, world } = item;
            // 总进度和卡册里的同名序号含义不同。只有遇到问题才为整册建立同名索引。
            const report = (code: Label, reason?: unknown) => issues.push({
                index: index + 1, name: user.name, number: (numbers ??= sameNameNumbers(items)).get(id),
                title: user.title, world, code, reason,
            });
            progress(index + 1, items.length, user.name);
            check(signal);
            const control = new AbortController();
            const cancel = () => control.abort();
            signal.addEventListener('abort', cancel, { once: true });
            const warnings: Label[] = [];
            try {
                if (item.invalid) throw new Error('invalidProfile');
                const result = await boundedRead(control, async local => {
                    check(signal);
                    verify(item);
                    const art = originals.get(id);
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
                                if (!reduced && (lastArt?.key !== art.key || lastArt.format !== art.format)) {
                                    const image = await readArtwork(art, local);
                                    check(local);
                                    lastArt = { key: art.key, format: art.format, image };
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
                    if (art !== undefined) warnings.push('backupNoArt');
                    return encode(await loadPortrait(id, local));
                });
                check(signal);
                verify(item);
                if (result.crc32 === undefined) throw new Error('workerFail');
                archive.add(fileLabel(user.name), result.png, result.crc32);
                if (world && !warnings.includes('backupNoBook')) included.add(world);
                count++;
                for (const code of warnings) report(code);
            } catch (reason) {
                check(signal);
                if (reason instanceof Error && ['archiveLimit', 'workerFail', 'backupChanged'].includes(reason.message)) throw reason;
                report('backupSkipped', reason);
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        }
        check(signal);
        if (changed) throw new Error('backupChanged');
        // 处理后面的卡时，先前的人设也可能被改名、换图、绑定或解绑。仅复核内存字段，图片不再读取。
        const current = api();
        for (const item of items) {
            if (item.invalid) continue;
            const live = getItem(item.id, current);
            if (!live || live.invalid || live.world !== item.world || !sameProfile(item.user, live.user) ||
                !sameArt(originals.get(item.id), source(item.id, current))) {
                throw new Error('backupChanged');
            }
        }
        if (included.size) {
            const names = new Set(current.getWorldInfoNames());
            for (const world of included) if (!names.has(world)) throw new Error('backupChanged');
        }
        return { blob: count ? archive.finish() : null, issues, count, total: items.length };
    } finally {
        batch.close();
        if (event && books.size) host.eventSource.removeListener(event, updated);
        for (const key of personaEvents) if (key) host.eventSource.removeListener(key, edited);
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
        for (const { name, number, title, world, code, reason } of issues) {
            const error = reason ? ' ' + s.words.readable(reason) : '';
            const card = [name.trim() || s.tr('untitled'), number, title.trim(), world && s.tr('book') + ' ' + world];
            details.append(make('li', '', card.filter(Boolean).join(' · ') + ' · ' + s.tr(code) + error));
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
