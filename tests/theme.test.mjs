import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const css = read('ui.css').replace(/\/\*[\s\S]*?\*\//g, '');

test('wide and narrow chat composers stay entirely under native control', () => {
    for (const file of [css, read('dist/main.js')]) {
        assert.doesNotMatch(file, /leftSendForm|rightSendForm|#send_form|#send_textarea|pmx-quick/);
    }
});

test('the editor keeps its only character and token count visible on narrow screens', () => {
    const rules = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g));
    for (const [, selector, values] of rules) {
        if (selector.includes('.pmx-editor-tools')) assert.doesNotMatch(values, /display:\s*none/);
    }
    assert.match(css, /\.pmx-description-head\s*\{[^}]*flex-wrap:\s*wrap/);
    assert.match(css, /\.pmx-description-head label\s*\{[^}]*flex-basis:\s*auto/);
});

test('theme colors come from the host, without redefining its variables', () => {
    for (const key of ['BodyColor', 'BlurTintColor', 'BorderColor', 'EmColor',
        'QuoteColor', 'UnderlineColor', 'ShadowColor']) {
        assert.ok(css.includes('var(--SmartTheme' + key), key);
    }
    assert.doesNotMatch(css, /--(?:SmartTheme\w+|mainFontFamily)\s*:/);
    assert.doesNotMatch(css, /#[a-f\d]{3,8}\b|(?:rgba?|hsla?)\(\s*[\d.]/i);
    assert.doesNotMatch(read('dist/library.js'), /pmx-light|getComputedStyle\(document\.body\)\.color/);
});

test('local theme variables have definitions and no circular references', () => {
    const refs = text => Array.from(text.matchAll(/var\(\s*(--pmx-[\w-]+)/g), m => m[1]);
    const graph = new Map();
    for (const [, name, value] of css.matchAll(/(--pmx-[\w-]+)\s*:\s*([^;{}]+)/g)) {
        graph.set(name, [...(graph.get(name) ?? []), ...refs(value)]);
    }
    const visited = new Set();
    function visit(key, path = []) {
        if (visited.has(key)) return;
        assert.ok(graph.has(key), 'Missing ' + key);
        assert.ok(!path.includes(key), [...path, key].join(' -> '));
        for (const ref of graph.get(key)) visit(ref, [...path, key]);
        visited.add(key);
    }
    for (const ref of refs(css)) visit(ref);
});

test('dialog backdrops use a tinted scrim without full-screen blur, and no-blur keeps panel backing', () => {
    const rules = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g));
    const hasRule = (selector, pattern) => rules.some(([, selectors, values]) =>
        selectors.split(',').some(item => item.trim() === selector) && pattern.test(values));
    assert.doesNotMatch(css, /backdrop-filter\s*:/);
    for (const target of ['#pmx-window::backdrop', '#pmx-window .pmx-pop::backdrop']) {
        assert.ok(hasRule(target, /background:\s*var\(--black50a\b/), target);
    }
    for (const target of ['body.no-blur #pmx-window', 'body.no-blur #pmx-window .pmx-pop']) {
        assert.ok(hasRule(target, /background-image:\s*linear-gradient\(var\(--pmx-backing\)/), target);
    }
});
