import type { Job, Output } from './worker.js';

// 只给可取消的读取设置截止时间。原生写入一旦开始，就要等宿主返回真实结果。
export async function boundedRead<T>(control: AbortController, load: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = control.signal;
    if (signal.aborted) throw new Error('cancel');
    let timedOut = false;
    let stop: () => void;
    const aborted = new Promise<never>((_, reject) => {
        stop = () => reject(new Error(timedOut ? 'readTimeout' : 'cancel'));
        signal.addEventListener('abort', stop, { once: true });
    });
    const timer = setTimeout(() => { timedOut = true; control.abort(); }, 30000);
    try { return await Promise.race([aborted, load(signal)]); }
    finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop!);
    }
}

// 小图走同一套校验器，仅在需要时加载。大图、转码和带书导出交给临时 Worker。
export async function work(job: Job, signal: AbortSignal): Promise<Output> {
    if (signal.aborted) throw new Error('cancel');
    if (job.image.size <= 64 * 1024 &&
        (job.kind === 'open' || (job.kind === 'save' && !job.archive && !job.book &&
            job.person.body.length + (job.person.notes?.length ?? 0) +
            (job.person.tags?.reduce((n, tag) => n + tag.length, 0) ?? 0) <= 16000))) {
        const [png, buffer] = await Promise.all([import('./png.js'), job.image.arrayBuffer()]);
        if (signal.aborted) throw new Error('cancel');
        const view = new DataView(buffer);
        if (buffer.byteLength >= 33 && png.isPng(new Uint8Array(buffer)) &&
            view.getUint32(16) <= 512 && view.getUint32(20) <= 512) {
            const chunks = png.inspectPng(buffer);
            if (png.needsOrientation(job, chunks) || (job.kind === 'open' && chunks.needsSrgb)) return background(job, signal);
            const result = await png.finishPng(job, chunks);
            if (signal.aborted) throw new Error('cancel');
            return result;
        }
    }
    return background(job, signal);
}

function newThread() {
    return new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'Persona Manager' });
}

// 批量备份逐张处理，复用同一条线程。超时或失败时彻底回收，晚到的结果不能串到下一张卡。
export function imageBatch() {
    let thread: Worker | undefined;
    const close = () => { thread?.terminate(); thread = undefined; };
    const save = async (job: Extract<Job, { kind: 'save' }>, signal: AbortSignal) => {
        if (signal.aborted) throw new Error('cancel');
        try { thread ??= newThread(); }
        catch { throw new Error('workerFail'); }
        try { return await background(job, signal, thread); }
        catch (e) { close(); throw e; }
    };
    return { save, close };
}

// 空闲时不保留 Worker。Blob 本身不可变，传给后台线程不需要先复制全图到主线程。
function background(job: Job, signal: AbortSignal, shared?: Worker): Promise<Output> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(new Error('cancel'));
        const thread = shared ?? newThread();
        const cancel = () => fail('cancel');
        const timer = setTimeout(() => fail('timeout'), 30000);
        let finished = false;
        function finish() {
            // 取消时，最后一条消息可能已经入队。同一个任务只释放一次。
            if (finished) return false;
            finished = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', cancel);
            thread.onmessage = thread.onmessageerror = thread.onerror = null;
            if (!shared) thread.terminate();
            return true;
        }
        function fail(code: string) { if (finish()) reject(new Error(code)); }
        signal.addEventListener('abort', cancel, { once: true });
        thread.onmessage = ({ data }: MessageEvent<Output | { error: string }>) => {
            if (!finish()) return;
            if ('error' in data) reject(new Error(data.error));
            else resolve(data);
        };
        thread.onerror = () => fail('workerFail');
        thread.onmessageerror = () => fail('workerFail');
        try { thread.postMessage(job); } catch { fail('workerFail'); }
    });
}

export function dataUrl(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('badPng'));
        reader.readAsDataURL(file);
    });
}
