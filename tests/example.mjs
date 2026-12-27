import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { png, tag } from './fixtures.mjs';
import { native, v2, v3 } from './demo.mjs';

// 用色块构造 PNG 测试图，无需第三方素材或绘图库。
function pixel(x, y) {
    const u = x - 240;
    const inside = Math.hypot(u, y - 187) < 64 || (Math.hypot(u/1.45, y - 365) < 93 && y < 375);
    if (inside) return [240, 249, 255];
    const ring = Math.hypot(u, y - 240);
    if (Math.abs(ring - 194) <= 1 || Math.abs(ring - 174) <= 2) return [148, 198, 236];
    const c = Math.max(0, 1 - ring / 380);
    return [28 + Math.floor(c*40), 57 + Math.floor(c*98), 91 + Math.floor(c*116)];
}
const target = resolve(process.argv[2] || 'examples');
mkdirSync(target, { recursive: true });
const example = card => ({ ...card, data: {
    ...card.data, creator_notes: '搭配档案室世界书。此行只是创作者注释。', tags: ['海港', '档案员', '航海'],
} });
const portrait = png([tag('chara', example(v2)), tag('ccv3', example(v3))], 480, pixel);
writeFileSync(join(target, 'demo.png'), portrait);
writeFileSync(join(target, '地图集.json'), JSON.stringify(native, null, 2));
writeFileSync(join(target, 'portrait.png'), png([], 480, pixel));
