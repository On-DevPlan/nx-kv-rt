#!/usr/bin/env node
// 把 assets/panel/（远程服务自带面板的静态文件）复制进 dist/rt/panel/，
// cli.js 运行时按自身位置解析（dist/rt/cli.js → dist/rt/panel）。
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'assets', 'panel');
const DST = join(ROOT, 'dist', 'rt', 'panel');

if (!existsSync(SRC)) {
  console.error('[copy-panel] 缺少 assets/panel/');
  process.exit(1);
}
rmSync(DST, { recursive: true, force: true });
mkdirSync(DST, { recursive: true });
for (const name of readdirSync(SRC)) {
  copyFileSync(join(SRC, name), join(DST, name));
}
console.log(`[copy-panel] assets/panel/ → dist/rt/panel/（${readdirSync(SRC).length} 个文件）`);
