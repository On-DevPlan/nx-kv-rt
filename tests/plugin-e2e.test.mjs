// 插件 server 半侧 ↔ rt 服务 ↔ 假 IdP 的进程内端到端：
// 覆盖「插件一键 OIDC 登录 → goah access_token 直通 rt → 准备图片 → 回填 done」整条链，
// 以及 Bearer 校验 / 续期 / PAT 兼容。假 IdP 只实现发现文档 + token + userinfo。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RtStore, sha256Hex } from '../src/rt/store.js';

/** PluginDb 的最小实现（宿主在事务里包一层，这里单文件直连即可）。 */
function fakePluginDb() {
  const db = new DatabaseSync(':memory:');
  return {
    exec: (sql) => db.exec(sql),
    get: (sql, params) => db.prepare(sql).get(...(params || [])),
    all: (sql, params) => db.prepare(sql).all(...(params || [])),
    run: (sql, params) => db.prepare(sql).run(...(params || [])),
  };
}

// ─── 假 IdP ───────────────────────────────────────────────────────────
const issued = new Set(); // 当前有效的 access_token
let idp;
let idpBase;
const idpServer = createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  const json = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (url.pathname === '/.well-known/openid-configuration') {
    return json(200, {
      issuer: idpBase,
      authorization_endpoint: `${idpBase}/oauth2/auth`,
      token_endpoint: `${idpBase}/oauth2/token`,
      userinfo_endpoint: `${idpBase}/oauth2/userinfo`,
    });
  }
  if (url.pathname === '/oauth2/token' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const form = new URLSearchParams(body);
      if (form.get('grant_type') === 'authorization_code') {
        if (form.get('code') !== 'good-code' || !form.get('code_verifier')) return json(400, { error: 'invalid_grant' });
        issued.add('at-from-code');
        return json(200, { access_token: 'at-from-code', refresh_token: 'rt-1', expires_in: 3600 });
      }
      if (form.get('grant_type') === 'refresh_token') {
        if (form.get('refresh_token') !== 'rt-1') return json(400, { error: 'invalid_grant' });
        issued.add('at-refreshed');
        return json(200, { access_token: 'at-refreshed', expires_in: 3600 });
      }
      return json(400, { error: 'unsupported_grant_type' });
    });
    return undefined;
  }
  if (url.pathname === '/oauth2/userinfo') {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!issued.has(token)) return json(401, { error: 'invalid_token' });
    return json(200, { sub: 'u1', preferred_username: 'fakeuser' });
  }
  return json(404, { error: 'not_found' });
});

let rt;
let home;
let kvHome;
let pat;
let plugin;
let migrateStorage;
const db = fakePluginDb();
const ctx = { storage: db, storageVersion: 2, log: () => {}, legacy: { take: async () => null } };

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'nxkv-rt-e2e-'));
  kvHome = mkdtempSync(join(tmpdir(), 'nxkv-rt-kvhome-'));
  process.env.NX_KV_HOME = kvHome;

  await new Promise((r) => idpServer.listen(0, r));
  idpBase = `http://127.0.0.1:${idpServer.address().port}`;

  const { startRtServer } = await import('../src/rt/server.js');
  rt = await startRtServer({
    port: 0,
    home,
    authMode: 'oidc',
    oidc: { issuer: idpBase, clientId: 'nx-kv-rt-test' },
  });
  process.env.NX_RT_DEFAULT_BASE_URL = `http://127.0.0.1:${rt.server.address().port}`;

  // 插件 server 的默认地址 / issuer / client_id 在模块加载时读环境变量——先设完再 import。
  process.env.NX_RT_OIDC_ISSUER = idpBase;
  process.env.NX_RT_OIDC_CLIENT_ID = 'nx-kv-rt-test';
  plugin = (await import('../src/server/index.js')).default;
  migrateStorage = (await import('../src/server/store.js')).migrateStorage;

  // 签一个 PAT（与 goah token 路径并存，老用法不回归）。
  const store = new RtStore(home);
  pat = 'rtp_test_pat';
  store.createToken('e2e', sha256Hex(pat));
  store.close();
});

after(() => {
  rt.close();
  idpServer.close();
  delete process.env.NX_KV_HOME;
  delete process.env.NX_RT_OIDC_ISSUER;
  delete process.env.NX_RT_OIDC_CLIENT_ID;
  delete process.env.NX_RT_DEFAULT_BASE_URL;
  rmSync(home, { recursive: true, force: true });
  rmSync(kvHome, { recursive: true, force: true });
});

const rtUrl = (path, token) =>
  fetch(process.env.NX_RT_DEFAULT_BASE_URL + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

async function seedEntry(title, text, withImage, groupIdOverride = 0) {
  const groups = (await (await rtUrl('/api/groups', pat)).json()).groups;
  const imageIds = [];
  if (withImage) {
    const up = await (
      await fetch(`${process.env.NX_RT_DEFAULT_BASE_URL}/api/images`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${pat}` },
        body: JSON.stringify({
          name: '截图.png',
          contentType: 'image/png',
          dataB64: Buffer.from('\x89PNG\r\n\x1a\nfake-image-bytes').toString('base64'),
        }),
      })
    ).json();
    imageIds.push(up.image.id);
  }
  const created = await (
    await fetch(`${process.env.NX_RT_DEFAULT_BASE_URL}/api/entries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${pat}` },
      body: JSON.stringify({ groupId: groupIdOverride || groups[0].id, title, text, imageIds }),
    })
  ).json();
  return { entry: created.entry, groupId: groupIdOverride || groups[0].id };
}

test('未登录：status 给出默认地址与登录入口，不带 token 调 rt 一律 401', async () => {
  assert.equal(migrateStorage(db, 0), 2);
  const st = await plugin.rpc.status(ctx);
  assert.equal(st.authed, false);
  assert.equal(st.hasToken, false);
  assert.ok(st.baseUrl.startsWith('http://127.0.0.1:'));
  assert.equal(st.clientId, 'nx-kv-rt-test');
  await assert.rejects(() => plugin.rpc.listEntries(ctx, { groupId: 1 }), /还没登录/);
  const res = await rtUrl('/api/groups');
  assert.equal(res.status, 401);
});

test('OIDC 登录链：授权地址 → 回跳换 token → rt 认 goah access_token', async () => {
  const { url } = await plugin.rpc.oidcAuthorizeUrl(ctx, {
    redirectUri: 'http://localhost:7877/plugins/nx-kv-rt/assets/oauth-callback.html',
    state: 'st-1',
    challenge: 'ch-1',
  });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, `${idpBase}/oauth2/auth`);
  assert.equal(u.searchParams.get('client_id'), 'nx-kv-rt-test');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:7877/plugins/nx-kv-rt/assets/oauth-callback.html');

  const cb = await plugin.rpc.oidcCallback(ctx, {
    code: 'good-code',
    verifier: 'verifier-1',
    redirectUri: 'http://localhost:7877/plugins/nx-kv-rt/assets/oauth-callback.html',
  });
  assert.equal(cb.ok, true);
  assert.equal(cb.hasRefresh, true);

  const st = await plugin.rpc.status(ctx);
  assert.equal(st.authed, true);
  assert.equal(st.user, 'fakeuser');
  assert.ok(st.groups.length >= 1);

  // goah token 直通：rt 侧 Bearer 校验走 IdP userinfo。
  const who = await (await rtUrl('/api/whoami', 'at-from-code')).json();
  assert.equal(who.authed, true);
  assert.equal(who.user, 'fakeuser');
  // whoami 恒 200 带 authed 位；受保护路由对无效 token 一律 401。
  assert.equal((await rtUrl('/api/whoami', 'at-bogus')).status, 200);
  assert.equal((await rtUrl('/api/groups', 'at-bogus')).status, 401);
  // 旧用法不回归：PAT 仍可用。
  assert.equal((await rtUrl('/api/whoami', pat)).status, 200);
});

test('prepare：拉远程条目并把图片落到本地；markDone 回填', async () => {
  const { entry, groupId } = await seedEntry('登录页面飘字', '点登录后按钮文字飘出，截图见附件', true);
  await plugin.rpc.setGroup(ctx, { groupId });
  const data = await plugin.rpc.listEntries(ctx, {});
  assert.equal(data.entries.some((e) => e.id === entry.id), true);

  const prepared = await plugin.rpc.prepare(ctx, { entryId: entry.id });
  assert.equal(prepared.title, '登录页面飘字');
  assert.equal(prepared.images.length, 1);
  assert.ok(existsSync(prepared.images[0].path));
  assert.equal(readFileSync(prepared.images[0].path).length, Buffer.from('\x89PNG\r\n\x1a\nfake-image-bytes').length);

  const done = await plugin.rpc.markDone(ctx, { entryId: entry.id, note: '已导入到本地队列「nx-kv」#42' });
  assert.equal(done.entry.status, 'done');
  const open = await plugin.rpc.listEntries(ctx, { status: 'open' });
  assert.equal(open.entries.some((e) => e.id === entry.id), false);
});

test('过期自动续期；续期失败则清登录态', async () => {
  // 把到期时间拨到过去 → ensureToken 应拿 refresh_token 换新 token。
  const { writeSettings } = await import('../src/server/store.js');
  writeSettings(db, { expiresAt: Date.now() - 1000 });
  const st = await plugin.rpc.status(ctx);
  assert.equal(st.authed, true);
  assert.equal((await rtUrl('/api/whoami', 'at-refreshed')).status, 200);

  // refresh_token 也失效 → 登录态被清，UI 回到登录按钮。
  writeSettings(db, { expiresAt: Date.now() - 1000, refreshToken: 'rt-expired' });
  const st2 = await plugin.rpc.status(ctx);
  assert.equal(st2.authed, false);
  assert.equal(st2.hasToken, false);
});

test('退出登录：清本机 token', async () => {
  await plugin.rpc.oidcCallback(ctx, {
    code: 'good-code',
    verifier: 'verifier-1',
    redirectUri: 'http://localhost:7877/plugins/nx-kv-rt/assets/oauth-callback.html',
  });
  await plugin.rpc.logout(ctx);
  const st = await plugin.rpc.status(ctx);
  assert.equal(st.authed, false);
});

test('工作空间 CRUD：新建 → 改名 → 空组删除；非空组拒绝删除', async () => {
  // 前置：重新登录（上个用例退出了）。
  await plugin.rpc.oidcCallback(ctx, {
    code: 'good-code',
    verifier: 'verifier-1',
    redirectUri: 'http://localhost:7877/plugins/nx-kv-rt/assets/oauth-callback.html',
  });
  const created = await plugin.rpc.createGroup(ctx, { name: '测试工作空间' });
  assert.ok(created.group.id > 0);
  const renamed = await plugin.rpc.renameGroup(ctx, { groupId: created.group.id, name: '改名后的组' });
  assert.equal(renamed.group.name, '改名后的组');
  const seeded = await seedEntry('挡删除的条目', '', false, created.group.id);
  await assert.rejects(() => plugin.rpc.deleteGroup(ctx, { groupId: created.group.id }), /1 条条目/);
  await plugin.rpc.deleteEntry(ctx, { entryId: seeded.entry.id });
  const removed = await plugin.rpc.deleteGroup(ctx, { groupId: created.group.id });
  assert.equal(removed.ok, true);
  assert.equal(removed.groups.some((g) => g.id === created.group.id), false);
  // 重名冲突被拒（新建同名）。
  await plugin.rpc.createGroup(ctx, { name: '重名冲突组' });
  await assert.rejects(() => plugin.rpc.createGroup(ctx, { name: '重名冲突组' }), /已被占用/);
});

test('条目 CRUD：saveEntry 新建与编辑，deleteEntry 删除；贴图通道', async () => {
  const groups = (await (await rtUrl('/api/groups', pat)).json()).groups;
  const created = await plugin.rpc.saveEntry(ctx, {
    groupId: groups[0].id,
    title: '【测试】md 条目',
    text: '# 标题\n\n- 列表项\n\n```js\nconst a = 1;\n```',
  });
  assert.equal(created.entry.title, '【测试】md 条目');
  const edited = await plugin.rpc.saveEntry(ctx, {
    entryId: created.entry.id,
    title: '【测试】md 条目（改）',
    text: '改后的正文',
  });
  assert.equal(edited.entry.title, '【测试】md 条目（改）');
  assert.equal(edited.entry.text, '改后的正文');
  const deleted = await plugin.rpc.deleteEntry(ctx, { entryId: created.entry.id });
  assert.equal(deleted.ok, true);
  const open = await plugin.rpc.listEntries(ctx, { groupId: groups[0].id, status: 'open' });
  assert.equal(open.entries.some((e) => e.id === created.entry.id), false);

  const up = await plugin.rpc.uploadImage(ctx, {
    name: 'diag.png',
    contentType: 'image/png',
    dataB64: Buffer.from('\x89PNG\r\n\x1a\nupload-probe').toString('base64'),
  });
  assert.ok(up.image.id);
  assert.equal((await rtUrl(`/images/${up.image.id}`, pat)).status, 200);
});
