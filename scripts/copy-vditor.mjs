#!/usr/bin/env node
// 把 vditor dist（参考仓库 npm 包 1:1 迁入 src/client/assets/vditor/）复制进 dist/client/assets/vditor/。
// 宿主静态路由放行 assets/**，编辑器运行时从 /plugins/<id>/assets/vditor/ 按需加载。
// 体积 ~24MB（含 echarts/graphviz 等按需模块），有意整目录原样带入，不做裁剪。
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src', 'client', 'assets', 'vditor');
const DST = join(ROOT, 'dist', 'client', 'assets', 'vditor');
if (!existsSync(join(SRC, 'index.min.js'))) {
  console.error('[copy-vditor] 缺少 src/client/assets/vditor/index.min.js（先按 README 迁入 vditor dist）');
  process.exit(1);
}
rmSync(DST, { recursive: true, force: true });
cpSync(SRC, DST, { recursive: true });
console.log('[copy-vditor] src/client/assets/vditor → dist/client/assets/vditor');
