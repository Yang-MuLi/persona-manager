import { artwork, exportArt, readArtwork, sameArt } from './art.js';
import { button, downloadFile, make } from './dom.js';
import { api, getItem, linkedPreferences, list, loadPortrait, portrait, readBook, sameNameNumbers, sameProfile, type Item } from './host.js';
import { pendingExtras } from './connections.js';
import { boundedRead, imageBatch } from './jobs.js';
import type { Label } from './labels.js';
import type { Library } from './library.js';
import type { Book } from './lore.js';
import { fileLabel } from './profile.js';
import { PngArchive } from './zip.js';

type Issue = { index: number; name: string; number: string | undefined; title: string; world: string; filename?: string; code: Label; reason?: unknown };
type Progress = (index: number, total: number, name: string) => void;
type CheckProgress = (done: number, total: number) => void;
type Host = ReturnType<typeof api>;

function check(signal: AbortSignal) {
    if (signal.aborted) throw new Error('cancel');
}

// 只比较要写进卡片的规范化内容。局域网 HTTP 通常没有 Web Crypto，酒馆也自带 SHA-256。
async function bookDigest(book: Book) {
    const text = JSON.stringify(book);
    if (globalThis.crypto?.subtle) {
        try {
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
            return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
        } catch { /* 浏览器拒绝时再试酒馆的库。 */ }
    }
    return window.SillyTavern.libs?.sha256?.(text) ?? '';
}

// 空引用和失效引用要分开。后者仍然可以用头像备份，但要给出缺少原图的提示。
function source(id: string, host: Host) {
    const refs = linkedPreferences(id, host).illustrations;
    if (refs && Object.hasOwn(refs, id)) return artwork(id, refs) ?? null;
}

// 版本取自真正打包的那次 GET。只留几个标头，不把头像 Blob 或整份响应挂在复查队列里。
function avatarVersion(id: string, headers: Headers) {
    const tag = headers.get('etag'), modified = headers.get('last-modified');
    if (tag || modified) {
        const size = headers.has('content-encoding') ? 0 : Number(headers.get('content-length'));
        return { id, tag, modified, size };
    }
}
type AvatarVersion = NonNullable<ReturnType<typeof avatarVersion>>;

function checkAvatar(before: AvatarVersion, response: Response) {
    if ([404, 410, 412].includes(response.status)) throw new Error('backupChanged');
    if (!response.ok) throw new Error('backupCheckFailed');
    const after = avatarVersion(before.id, response.headers);
    if (!after) return;
    // 修改时间只精确到秒。没有可比较的 ETag 时，用未压缩的字节数补查同秒覆盖。
    const changed = before.tag && after.tag ? before.tag !== after.tag :
        (before.modified && after.modified && before.modified !== after.modified) ||
        (before.size > 0 && after.size > 0 && before.size !== after.size);
    if (changed) throw new Error('backupChanged');
}

async function verifyAvatars(versions: AvatarVersion[], signal: AbortSignal, progress?: CheckProgress) {
    const total = versions.length;
    let next = 0, done = 0;
    // 只启动固定数量的读取任务。每个请求单独计时，避免大卡册共同消耗一次超时额度。
    const readers = Array.from({ length: Math.min(4, total) }, () => new AbortController());
    const stop = () => { for (const reader of readers) reader.abort(); };
    signal.addEventListener('abort', stop, { once: true });
    try {
        progress?.(0, total);
        await Promise.all(readers.map(async reader => {
            while (next < total) {
                check(reader.signal);
                const version = versions[next++]!;
                const response = await boundedRead(reader, local => fetch(portrait(version.id), {
                    method: 'HEAD', cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: local,
                })).catch(() => {
                    check(signal);
                    throw new Error('backupCheckFailed');
                });
                check(reader.signal);
                // 头像接口拒绝 HEAD 时，这条任务就此结束。四条都被拒绝就不再逐张请求。
                if (response.status === 405 || response.status === 501) return;
                checkAvatar(version, response);
                done++;
                progress?.(done, total);
            }
        }));
    } finally {
        signal.removeEventListener('abort', stop);
        stop();
    }
}

export async function buildBackup(signal: AbortSignal, progress: Progress, checking?: CheckProgress) {
    check(signal);
    // 按下按钮时读全部已保存人设。不能从当前页、搜索结果、收藏或编辑草稿收集。
    const items = list();
    if (!items.length) throw new Error('emptyBackup');
    if (items.length > 0xffff) throw new Error('archiveLimit');
    const host = api();
    // 保存取景数值的副本。即使宿主原地修改 crop，也不能把新图配上旧人设。
    const originals = new Map<string, ReturnType<typeof source>>();
    // 只有 A、B、A 这样的间隔引用可能重读。连续共用一本书时沿用最近一份，连摘要也不用算。
    const books = new Set<string>();
    const digests = new Map<string, string | null>();
    let previous = '';
    for (const { id, world } of items) {
        const art = source(id, host);
        originals.set(id, art && { ...art, crop: { ...art.crop } });
        if (!world || world === previous) continue;
        if (books.has(world)) digests.set(world, null);
        books.add(world);
        previous = world;
    }
    const archive = new PngArchive();
    const batch = imageBatch();
    const versions: AvatarVersion[] = [];
    const issues: Issue[] = [];
    let count = 0;
    // 连续副本常共用图片和世界书。仅缓存上一份，不让整本卡册的原件常驻内存。
    let lastArt: { key: string; format: string; image: Blob } | undefined;
    let lastBook: Book | undefined;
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
            const report = (code: Label, filename?: string, reason?: unknown) => issues.push({
                index: index + 1, name: user.name, number: (numbers ??= sameNameNumbers(items)).get(id),
                title: user.title, world, code, reason, ...(filename && { filename }),
            });
            progress(index + 1, items.length, user.name);
            check(signal);
            const control = new AbortController();
            const cancel = () => control.abort();
            signal.addEventListener('abort', cancel, { once: true });
            const warnings: Label[] = [];
            let version: AvatarVersion | undefined;
            try {
                if (item.invalid) throw new Error('invalidProfile');
                const result = await boundedRead(control, async local => {
                    check(signal);
                    verify(item);
                    const art = originals.get(id);
                    // 只并行读取当前卡的书和图，不预读下一张大图。原图、封面和头像共用同一次读书。
                    let book = lastBook?.name === world ? lastBook : undefined;
                    let pending = world && !book ? readBook(world, local).catch(() => undefined) : undefined;
                    check(local);
                    const encode = async (image: Blob, source?: ReturnType<typeof exportArt>) => {
                        if (pending) {
                            book = await pending;
                            pending = undefined;
                            check(local);
                            const before = digests.get(world);
                            if (book && before !== undefined) {
                                const digest = await bookDigest(book).catch(() => '');
                                check(local);
                                // null 表示尚未读过。缺书照常给部分备份提示，只有重读时才要求能核对。
                                if (before === null) digests.set(world, digest);
                                else if (!before || !digest) throw new Error('backupBookCheckFailed');
                                else if (digest !== before) throw new Error('backupChanged');
                            }
                            if (book) lastBook = book;
                            else warnings.unshift('backupNoBook');
                        }
                        const attempt = (include?: Book) => batch.save({
                            kind: 'save', image, person: user, fullResolution: !!source,
                            archive: source ? { frame: source.frame } : {}, ...(include ? { book: include } : {}),
                            ...(source && { expectedSize: source.expectedSize }),
                        }, local);
                        try { return await attempt(book); }
                        catch (e) {
                            // 立绘合并超限时仍优先尝试带书的封面。头像已是最后一张图，去书再试一次。
                            if (!book || !(e instanceof Error) ||
                                !(e.message === 'tooMuchText' || (!source && e.message === 'tooLarge'))) throw e;
                            check(local);
                            const result = await attempt();
                            warnings.push('backupNoBook');
                            return result;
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
                                const output = await encode(image, exportArt(art, reduced));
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
                    return encode(await loadPortrait(id, local, headers => { version = avatarVersion(id, headers); }));
                });
                check(signal);
                verify(item);
                if (result.crc32 === undefined) throw new Error('workerFail');
                const filename = archive.add(fileLabel(user.name), result.png, result.crc32);
                if (version) versions.push(version);
                if (world && !warnings.includes('backupNoBook')) included.add(world);
                count++;
                for (const code of warnings) report(code, filename);
            } catch (reason) {
                // 一张图也没读到时不会走到 encode，及时收回还在等响应的读书请求。
                control.abort();
                check(signal);
                if (reason instanceof Error && ['archiveLimit', 'workerFail', 'backupChanged', 'backupBookCheckFailed'].includes(reason.message)) throw reason;
                report('backupSkipped', undefined, reason);
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        }
        check(signal);
        if (changed) throw new Error('backupChanged');
        if (versions.length) {
            batch.close();
            lastArt = undefined;
            lastBook = undefined;
            await verifyAvatars(versions, signal, checking);
            check(signal);
            if (changed) throw new Error('backupChanged');
        }
        // 所有异步读取结束后再复核本页字段，复查头像期间的编辑也要能拦住。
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
        // 待核对资料可能已经没有对应的原生卡。只报旧文件名，不把附注或立绘混进新卡的 PNG。
        const pending = new Set(pendingExtras(current).filter(({ entry }) => entry.cardInfo || entry.illustration).map(row => row.id));
        for (const id of pending) issues.push({ index: 0, name: id, number: undefined, title: '', world: '', code: 'backupUnlinked' });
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
        }, (done, total) => {
            meter.max = total;
            meter.value = done;
            status.textContent = s.tr('backupChecking') + ' · ' + done + ' / ' + total;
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
        for (const { index, name, number, title, world, filename, code, reason } of issues) {
            const error = reason ? ' ' + s.words.readable(reason) : '';
            const card = [index && s.tr('backupIndex') + ' ' + index, name.trim() || s.tr('untitled'), number,
                title.trim() && s.tr('title') + ' ' + title.trim(), world && s.tr('book') + ' ' + world,
                filename && s.tr('backupFile') + ' ' + filename];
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
