// 检查编译后的真实引用。按钮上的 “import” 和描述中的同名文字不属于模块依赖。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { argv } from 'node:process';
import ts from 'typescript';

const root = resolve(argv[2]);
const entry = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8')).js;
const pending = [entry], seen = new Set();
const modules = new Set(readdirSync(resolve(root, 'dist')).map(name => 'dist/' + name));

// 仅处理打包器在临时目录内重建的模块，开发目录保留易读的 tsc 输出。
if (argv[3] === '--compact') {
    const { minify } = await import('terser');
    for (const path of modules) {
        const file = resolve(root, path);
        const { code } = await minify(readFileSync(file, 'utf8'), {
            ecma: 2022, module: true, mangle: true, compress: { passes: 2, unsafe: false }, format: { comments: false },
        });
        if (!code) throw new Error('Empty module ' + path);
        writeFileSync(file, code + '\n');
    }
}

while (pending.length) {
    const path = pending.pop();
    if (seen.has(path)) continue;
    if (!modules.has(path)) throw new Error('Missing or incorrectly cased module ' + path);
    seen.add(path);
    const code = readFileSync(resolve(root, path), 'utf8');
    const source = ts.createSourceFile(path, code, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
    function follow(spec) {
        if (!spec || !ts.isStringLiteralLike(spec) || !/^\.\/[\w.-]+\.js$/.test(spec.text)) {
            throw new Error('Expected a literal local module path in ' + path);
        }
        pending.push(posix.join(posix.dirname(path), spec.text));
    }
    function visit(node) {
        if (ts.isImportDeclaration(node)) follow(node.moduleSpecifier);
        if (ts.isExportDeclaration(node) && node.moduleSpecifier) follow(node.moduleSpecifier);
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const spec = node.arguments[0];
            // 仅 host 可读取酒馆入口和原生人设面板，其他动态依赖仍须在安装包内。
            const core = path === 'dist/host.js' && node.arguments.length === 1 &&
                spec && ts.isStringLiteral(spec) && (spec.text === '/script.js' || spec.text === '/scripts/personas.js');
            if (!core) follow(spec);
        }
        if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL'
            && node.arguments?.[1]?.getText(source) === 'import.meta.url') {
            // 语言目录只供 labels 加载 JSON，目录清单和每个语言包由 package.py 单独校验。
            const spec = node.arguments[0];
            if (!(path === 'dist/labels.js' && spec && ts.isStringLiteralLike(spec) && spec.text === '../locales/')) {
                follow(spec);
            }
        }
        ts.forEachChild(node, visit);
    }
    visit(source);
}
if (seen.size !== modules.size) throw new Error('Unreachable sidecar or missing Worker reference');
