import type { Job, Output, Request } from './worker.js';

// 只给可取消的读取设置截止时间。原生写入一旦开始，就要等宿主返回真实结果。
export async function boundedRead<T>(control: AbortController, load: (signal: AbortSignal) => Promise<T>, timeout = 30000): Promise<T> {
    const signal = control.signal;
    if (signal.aborted) throw new Error('cancel');
    let timedOut = false;
    let stop: () => void;
    const aborted = new Promise<never>((_, reject) => {
        stop = () => reject(new Error(timedOut ? 'readTimeout' : 'cancel'));
        signal.addEventListener('abort', stop, { once: true });
    });
    const timer = setTimeout(() => { timedOut = true; control.abort(); }, timeout);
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
    try { return new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'Persona Manager' }); }
    catch { throw new Error('workerFail'); }
}

// 批量备份逐张处理，复用同一条线程。超时或失败时彻底回收，晚到的结果不能串到下一张卡。
export function imageBatch() {
    let thread: Worker | undefined;
    let previous: Blob | undefined;
    const close = () => { thread?.terminate(); thread = previous = undefined; };
    const save = async (job: Extract<Job, { kind: 'save' }>, signal: AbortSignal, keepImage = false) => {
        if (signal.aborted) throw new Error('cancel');
        thread ??= newThread();
        // 结构化克隆后线程内的 Blob 不再全等，在主线程核对同一个不可变对象。相同 URL 并不够。
        const reuseImage = previous === job.image;
        previous = undefined;
        try {
            const output = await background(keepImage || reuseImage ? { ...job, keepImage, reuseImage } : job, signal, thread);
            if (keepImage) previous = job.image;
            return output;
        } catch (e) { close(); throw e; }
    };
    return { save, close };
}

// 空闲时不保留 Worker。Blob 本身不可变，传给后台线程不需要先复制全图到主线程。
function background(job: Request, signal: AbortSignal, shared?: Worker): Promise<Output> {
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
