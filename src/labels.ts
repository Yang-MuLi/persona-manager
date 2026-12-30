// 只借用英文包的键做类型检查，翻译以普通 JSON 分发，增补语言无需编译。
export type Label = keyof typeof import('../locales/en.json');
type Pack = Partial<Record<Label, string>>;
type Entry = { id: string; name: string };
const folder = new URL('../locales/', import.meta.url);
const storageKey = 'persona-manager.language.v1';
const limit = 256 * 1024;

async function load(id: string): Promise<unknown> {
    const response = await fetch(new URL(id + '.json', folder), {
        mode: 'same-origin', redirect: 'error', cache: 'no-cache', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || !response.body) throw new Error('langFail');
    // 代理压缩后 Content-Length 可能远小于实际收到的翻译文件。
    let size = 0;
    const bounded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(bytes, stream) {
            size += bytes.byteLength;
            if (size > limit) throw new Error('langFail');
            stream.enqueue(bytes);
        },
    }));
    return new Response(bounded).json();
}

function catalog(data: unknown) {
    const entries = new Map<string, string>();
    if (Array.isArray(data)) for (const row of data) {
        const id = row?.id, name = row?.name;
        // 文件名只取白名单中的语言代码，不允许清单指定路径或远程地址。
        if (typeof id !== 'string' || id.length > 40 || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(id)
            || /^(?:aux|con|nul|prn)$/.test(id) || entries.has(id)) continue;
        if (typeof name === 'string' && name.trim() && name.length <= 64) entries.set(id, name.trim());
    }
    for (const id of ['zh-cn', 'en']) if (!entries.has(id)) entries.set(id, id.toUpperCase());
    return Array.from(entries, ([id, name]) => ({ id, name }));
}

function strings(data: unknown, base?: Pack): Pack {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('langFail');
    const valid: Pack = Object.create(null);
    for (const [key, value] of Object.entries(data)) {
        if (base && !Object.hasOwn(base, key)) continue;
        if (typeof value === 'string' && value.trim()) valid[key as Label] = value;
    }
    if (!Object.keys(valid).length || (!base && (!valid.brand || !valid.language))) throw new Error('langFail');
    return valid;
}

function match(entries: Entry[], locale: string) {
    const lang = locale.toLowerCase().replaceAll('_', '-');
    const parts = lang.split('-');
    const stem = parts[0]!;
    while (parts.length) {
        const code = parts.join('-');
        if (entries.some(item => item.id === code)) return code;
        parts.pop();
    }
    if (stem === 'zh') return 'zh-cn';
    return entries.find(item => item.id.startsWith(stem + '-'))?.id ?? 'en';
}

export class Translations {
    private messages: Pack;
    private alternate?: { id: string; messages: Pack };
    current = 'en';
    choice = 'auto';

    private constructor(readonly entries: Entry[], private readonly english: Pack) {
        this.messages = english;
    }

    static async open(host: string, legacy?: string) {
        let preferred = legacy === 'zh' ? 'zh-cn' : legacy;
        try { preferred = localStorage.getItem(storageKey) ?? preferred; }
        catch { /* 浏览器禁用站点存储时仍可切换语言。 */ }
        // 内置简中肯定在清单里，可和英文同时请求。其他地区变体和社区包先等清单确认文件名。
        const chinese = preferred === 'zh-cn' || ((!preferred || preferred === 'auto') && /^zh[-_]cn$/i.test(host));
        const entries = load('index').catch(() => null).then(catalog);
        const selected = entries.then(list => {
            const choice = list.find(item => item.id === preferred)?.id ?? 'auto';
            return { choice, id: choice === 'auto' ? match(list, host) : choice };
        });
        const translation = chinese ? load('zh-cn') : selected.then(({ id }) => id === 'en' ? null : load(id));
        const [list, english, { choice, id }, data] = await Promise.all([
            entries, load('en'), selected, translation.catch(() => null),
        ]);
        const words = new Translations(list, strings(english));
        try { words.select(choice, id, id === 'en' ? words.english : strings(data, words.english)); }
        catch { words.choice = 'en'; } // 已卸载或损坏的语言包不能让整个面板打不开。
        return words;
    }

    text(key: Label): string {
        return this.messages[key] ?? this.english[key] ?? key;
    }

    readable(reason: unknown) {
        const message = this.text(reason instanceof Error && Object.hasOwn(this.english, reason.message)
            ? reason.message as Label : 'failed');
        return reason instanceof Error && reason.cause === 'artCleanupPending'
            ? message + ' ' + this.text('artCleanupPending') : message;
    }

    private select(choice: string, id: string, messages: Pack) {
        // 英文是缺词时的后备，只额外缓存最近一份译文，中英文反复切换不再请求文件。
        if (id !== 'en') this.alternate = { id, messages };
        this.current = id;
        this.choice = choice;
        this.messages = messages;
    }

    async choose(choice: string, host: string, signal: AbortSignal) {
        const id = choice === 'auto' ? match(this.entries, host) : choice;
        if (!this.entries.some(item => item.id === id)) throw new Error('langFail');
        let messages = this.messages;
        if (id !== this.current) {
            try {
                messages = id === 'en' ? this.english : this.alternate?.id === id ? this.alternate.messages
                    : strings(await load(id), this.english);
            }
            catch { throw new Error('langFail'); }
        }
        if (signal.aborted) throw new Error('cancel');
        this.select(choice, id, messages);
        // 保留旧版偏好作为首次打开时的默认值。包括 auto 在内的新选择不触发酒馆整份设置写入。
        try { localStorage.setItem(storageKey, choice); return true; }
        catch { return false; }
    }
}
