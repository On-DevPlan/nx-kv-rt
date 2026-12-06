#!/usr/bin/env node
// 构建期校验：package.json 的 version 必须与插件 definePlugin 声明的一致。
// 发布过一次 0.4.1 但插件内还是 0.4.0 的事故，靠这条闸门挡住。
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const server = readFileSync(join(ROOT, 'src', 'server', 'index.ts'), 'utf8');
const m = /version:\s*'([^']+)'/.exec(server);
const pluginVersion = m ? m[1] : '';
if (!pluginVersion) {
  console.error('[check-version] 找不到 definePlugin 的 version 声明');
  process.exit(1);
}
if (pluginVersion !== pkgVersion) {
  console.error(`[check-version] 版本不一致：package.json=${pkgVersion} 插件=${pluginVersion}`);
  process.exit(1);
}
console.log(`[check-version] ${pkgVersion} OK`);
