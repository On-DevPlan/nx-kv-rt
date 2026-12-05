#!/usr/bin/env node
// 把 OIDC 回跳页（src/client/oauth-callback.html）复制进 dist/client/assets/。
// 宿主静态路由只放行 client.js / style.css / assets/**，回调地址落在
// /plugins/<id>/assets/oauth-callback.html（goah 里按这个地址注册 redirect_uri）。
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(ROOT, 'src', 'client', 'oauth-callback.html');
const dst = join(ROOT, 'dist', 'client', 'assets', 'oauth-callback.html');
if (!existsSync(src)) {
  console.error('[copy-callback] 缺少 src/client/oauth-callback.html');
  process.exit(1);
}
mkdirSync(dirname(dst), { recursive: true });
copyFileSync(src, dst);
console.log('[copy-callback] src/client/oauth-callback.html → dist/client/assets/');
