import { artwork, exportArt, readArtwork, sameArt } from './art.js';
import { button, downloadFile, make } from './dom.js';
import { api, getItem, linkedPreferences, list, loadPortrait, portrait, readBook, sameNameNumbers, sameProfile, type Item } from './host.js';
import { guardRestore, isRestoreConflict, pendingExtras } from './connections.js';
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

// 一张卡最多用 30 秒。可选资源单独中止，给封面、头像和编码留时间，不能让晚到的结果写进下一张卡。
async function readUntil<T>(parent: AbortSignal, deadline: number, read: (signal: AbortSignal) => Promise<T>) {
    check(parent);
    const left = deadline - performance.now();
    if (left <= 0) throw new Error('readTimeout');
    const child = new AbortController();
    const stop = () => child.abort();
    parent.addEventListener('abort', stop, { once: true });
    try { return await boundedRead(child, read, left); }
    finally { parent.removeEventListener('abort', stop); }
}

type Picture = {
    image: Blob;
    spec?: ReturnType<typeof exportArt>;
    warning?: 'backupReduced' | 'backupNoArt';
    version?: AvatarVersion;
};

// 缓存只属于这一份备份。书的摘要在第一次真正使用时计算，连续副本无需重读或重复计算。
function cardWriter(digests: Map<string, string | null>) {
    const batch = imageBatch();
    let lastArt: { key: string; format: string; image: Blob } | undefined;
    let lastBook: Book | undefined;
    function close() {
        batch.close();
        lastArt = lastBook = undefined;
    }

    async function checkedBook(world: string, pending: Promise<Book | undefined>, signal: AbortSignal) {
        const book = await pending;
        check(signal);
        if (!book) return;
        const before = digests.get(world);
        if (before !== undefined) {
            const digest = await bookDigest(book).catch(() => '');
            check(signal);
            if (before === null) digests.set(world, digest);
            else if (!before || !digest) throw new Error('backupBookCheckFailed');
            else if (digest !== before) throw new Error('backupChanged');
        }
        lastBook = book;
        return book;
    }

    async function save({ id, user, world }: Item, art: ReturnType<typeof source>, signal: AbortSignal,
        next?: ReturnType<typeof source>, nextWorld?: string) {
        const start = performance.now();
        let book = lastBook?.name === world ? lastBook : undefined;
        // 等书也会推迟图片解码。立绘有封面时，必须在封面截止之前知道原图能否使用。
        const first = start + (art?.scaled ? 18000 : 24000);
        let pending = world && !book ? readUntil(signal, first, s => readBook(world, s)).catch(() => undefined) : undefined;
        const encode = async (picture: Picture, include?: Book) => {
            const { image, spec } = picture;
            const original = spec && !picture.warning ? art : undefined;
            const keepImage = original?.format === 'png' && next?.format === 'png' && next.key === original.key;
            const keepBook = !!include && world === nextWorld;
            const output = await batch.save({
                kind: 'save', image, person: user, fullResolution: !!spec,
                archive: spec ? { frame: spec.frame } : {}, ...(include && { book: include }),
                ...(spec && { expectedSize: spec.expectedSize }),
            }, signal, keepImage, keepBook);
            // 下载成功的图片也可能缺块。等后台实际校验并写出卡片后，才让下一张复用原图。
            if (original && lastArt?.image !== image) lastArt = { key: original.key, format: original.format, image };
            return { output, picture, included: !!include };
        };
        const smaller: Picture[] = [];
        let reason: unknown;
        // 原图、封面、头像依次尝试。只有图文合并超限时才暂存已读图的引用，先争取把书也带走。
        for (const variant of !art ? ['avatar'] : art.scaled ? ['full', 'cover', 'avatar'] : ['full', 'avatar']) {
            check(signal);
            let picture: Picture;
            try {
                if (variant === 'avatar' || !art) {
                    let version: AvatarVersion | undefined;
                    const get = (s: AbortSignal) => loadPortrait(id, s, headers => { version = avatarVersion(id, headers); });
                    const image = smaller.length ? await readUntil(signal, start + 26000, get) : await get(signal);
                    picture = { image, ...(version && { version }), ...(art !== undefined && { warning: 'backupNoArt' }) };
                } else {
                    const cover = variant === 'cover';
                    let image: Blob;
                    if (!cover && lastArt?.key === art.key && lastArt.format === art.format) image = lastArt.image;
                    else {
                        if (!cover) lastArt = undefined;
                        image = await readUntil(signal, cover ? start + 24000 : first, s => readArtwork(art, s, cover));
                        check(signal);
                    }
                    picture = { image, spec: exportArt(art, cover), ...(cover && { warning: 'backupReduced' }) };
                }
            } catch (e) {
                check(signal);
                reason = e;
                continue;
            }
            if (pending) {
                book = await checkedBook(world, pending, signal);
                pending = undefined;
            }
            check(signal);
            try { return await encode(picture, book); }
            catch (e) {
                check(signal);
                if (book && e instanceof Error && e.message === 'tooMuchText') {
                    // 书本身装不下。去书后原图仍可能太大或损坏，继续走相同的图源回退。
                    book = undefined;
                    try { return await encode(picture); }
                    catch (withoutBook) { e = withoutBook; }
                }
                if (!imageError(e)) throw e;
                if (book && e.message === 'tooLarge') smaller.push(picture);
                reason = e;
            }
        }
        // 带书的版本都失败后才去书重试，仍优先保留原图和取景。只为实际采用的图记录警告与头像标头。
        for (const picture of smaller) {
            check(signal);
            try { return await encode(picture); }
            catch (e) {
                if (!imageError(e)) throw e;
                reason = e;
            }
        }
        throw reason;
    }
    return { save, close };
}

function imageError(e: unknown): e is Error {
    return e instanceof Error && ['artMissing', 'tooLarge', 'badPng', 'badCrc', 'dimensions', 'photoType', 'duplicate'].includes(e.message);
}

export async function buildBackup(signal: AbortSignal, progress: Progress, checking?: CheckProgress) {
    check(signal);
    // 按下按钮时读全部已保存人设。不能从当前页、搜索结果、收藏或编辑草稿收集。
    const items = list();
    if (!items.length) throw new Error('emptyBackup');
    if (items.length > 0xffff) throw new Error('archiveLimit');
    const host = api();
    // 保存取景数值的副本。即使宿主原地修改 crop，也不能把新图配上旧人设。
    const conflicts = new Set<string>();
    const originals = new Map<string, ReturnType<typeof source>>();
    // 只有 A、B、A 这样的间隔引用可能重读。连续共用一本书时沿用最近一份，连摘要也不用算。
    const books = new Set<string>();
    const digests = new Map<string, string | null>();
    let previous = '';
    for (const { id, world } of items) {
        guardRestore(host, id);
        if (isRestoreConflict(host, id)) { conflicts.add(id); continue; }
        const art = source(id, host);
        originals.set(id, art && { ...art, crop: { ...art.crop } });
        if (!world || world === previous) continue;
        if (books.has(world)) digests.set(world, null);
        books.add(world);
        previous = world;
    }
    const archive = new PngArchive();
    const writer = cardWriter(digests);
    const versions: AvatarVersion[] = [];
    const issues: Issue[] = [];
    let count = 0;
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
            if (conflicts.has(id)) { report('backupSkipped', undefined, new Error('restoreConflict')); continue; }
            const control = new AbortController();
            const cancel = () => control.abort();
            signal.addEventListener('abort', cancel, { once: true });
            try {
                if (item.invalid) throw new Error('invalidProfile');
                verify(item);
                const next = items[index + 1];
                const { output, picture, included: withBook } = await boundedRead(control, local =>
                    writer.save(item, originals.get(id), local, next && originals.get(next.id), next?.world));
                check(signal);
                verify(item);
                if (output.crc32 === undefined) throw new Error('workerFail');
                const filename = archive.add(fileLabel(user.name), output.png, output.crc32);
                if (picture.version) versions.push(picture.version);
                if (withBook) included.add(world);
                else if (world) report('backupNoBook', filename);
                if (picture.warning) report(picture.warning, filename);
                count++;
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
        writer.close();
        if (versions.length) {
            await verifyAvatars(versions, signal, checking);
            check(signal);
            if (changed) throw new Error('backupChanged');
        }
        // 所有异步读取结束后再复核本页字段，复查头像期间的编辑也要能拦住。
        const current = api();
        for (const item of items) {
            if (item.invalid || conflicts.has(item.id)) continue;
            if (isRestoreConflict(current, item.id)) throw new Error('backupChanged');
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
        writer.close();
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
