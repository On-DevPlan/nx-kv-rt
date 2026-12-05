#!/usr/bin/env node
// 把清单声明的插件图标（nxkv.icon，包内 SVG）复制进 dist/client/<同一相对路径>。
// 宿主按 /plugins/<pluginId>/<nxkv.icon> 原样直发，发布包里必须有这个文件。
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const rel = String(pkg?.nxkv?.icon || '');
if (!rel) {
  console.log('[copy-icon] 清单没有 nxkv.icon，跳过');
  process.exit(0);
}
if (!/^assets\/[\w.-]+\.svg$/i.test(rel)) {
  console.error(`[copy-icon] nxkv.icon 只接受包内 SVG 相对路径（assets/xxx.svg），收到: ${rel}`);
  process.exit(1);
}
const src = join(ROOT, rel);
const dst = join(ROOT, 'dist/client', rel);
if (!existsSync(src)) {
  console.error(`[copy-icon] 清单声明了 ${rel}，但包内没有这个文件`);
  process.exit(1);
}
mkdirSync(dirname(dst), { recursive: true });
copyFileSync(src, dst);
console.log(`[copy-icon] ${rel} → dist/client/${rel}`);
