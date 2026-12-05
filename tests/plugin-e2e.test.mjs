// 插件 server ↔ 假 devctr 后端 的进程内端到端：
// OIDC 换 JWT → 组 CRUD → KV 条目 CRUD → 贴图 → prepare 图片落盘 → markDone 回填。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** PluginDb 的最小实现（宿主在事务里包一层，这里内存库直连即可）。 */
function fakePluginDb() {
  const db = new DatabaseSync(':memory:');
  return {
    exec: (sql) => db.exec(sql),
    get: (sql, params) => db.prepare(sql).get(...(params || [])),
    all: (sql, params) => db.prepare(sql).all(...(params || [])),
    run: (sql, params) => db.prepare(sql).run(...(params || [])),
  };
}

// ─── 假 devctr 后端 ──────────────────────────────────────────────────
const kv = new Map(); // key → value(JSON 字符串)
const groups = [{ id: 1, name: '默认工作空间', createdAt: '2026-12-06T00:00:00Z' }];
const files = new Map(); // fileId → Buffer
let groupSeq = 1;
const idpServer = createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  const json = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: status === 200 ? 0 : status, message: status === 200 ? 'OK' : 'err', data }));
  };
  if (url.pathname === '/api/v1/user/oidc/config') {
    return json(200, {
      enabled: true,
      issuer: 'http://idp.test',
      clientId: 'dev-ctr-hello',
      redirectUri: 'http://idp.test/static/oidc-login.html',
      scopes: ['openid', 'profile', 'email'],
      authorizationEndpoint: 'http://idp.test/oauth2/auth',
      endSessionEndpoint: 'http://idp.test/oauth2/logout',
      idpAvailable: true,
    });
  }
  if (url.pathname === '/api/v1/user/oidc/callback' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const form = JSON.parse(body || '{}');
      if (form.code !== 'good-code' || !form.codeVerifier) return json(400, {});
      json(200, {
        token: 'jwt-1',
        userId: 8,
        nickname: 'fakeuser',
        username: 'fake',
        email: 'fake@test',
        sub: 'sub-1',
        provisioned: false,
        identityBound: true,
      });
    });
    return undefined;
  }
  const authOk = String(req.headers.authorization || '') === 'Bearer jwt-1';
  const protectedApi = url.pathname.startsWith('/api/v1/groups') || url.pathname.startsWith('/api/v1/kv') || url.pathname.startsWith('/api/v1/files') || url.pathname === '/api/v1/user/info';
  if (protectedApi && !authOk) return json(401, {});
  if (url.pathname === '/api/v1/user/info') {
    return json(200, { nickname: 'fakeuser', username: 'fake', email: 'fake@test' });
  }
  if (url.pathname === '/api/v1/groups' && req.method === 'GET') return json(200, { groups });
  if (url.pathname === '/api/v1/groups' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { name } = JSON.parse(body || '{}');
      groupSeq += 1;
      const g = { id: groupSeq, name, createdAt: '2026-12-06T00:00:00Z' };
      groups.push(g);
      json(200, { group: g });
    });
    return undefined;
  }
  const gm = /^\/api\/v1\/groups\/(\d+)$/.exec(url.pathname);
  if (gm) {
    const id = Number(gm[1]);
    const idx = groups.findIndex((g) => g.id === id);
    if (req.method === 'PUT' || req.method === 'PATCH') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const { name } = JSON.parse(body || '{}');
        if (idx >= 0) groups[idx].name = name;
        json(200, { group: groups[idx] || { id, name } });
      });
      return undefined;
    }
    if (req.method === 'DELETE') {
      if (idx >= 0) groups.splice(idx, 1);
      return json(200, { ok: true });
    }
  }
  if (url.pathname.startsWith('/api/v1/kv')) {
    // KV 按 groupId 分命名空间（与 devctr 一致）：组间互不可见。
    const key = decodeURIComponent(url.pathname.slice('/api/v1/kv/'.length));
    const qGroup = url.searchParams.get('groupId') || '0';
    if (req.method === 'GET') {
      const k = `${qGroup}:${key}`;
      return kv.has(k) ? json(200, { value: kv.get(k) }) : json(200, null);
    }
    if (req.method === 'DELETE') {
      kv.delete(`${qGroup}:${key}`);
      return json(200, { message: 'deleted' });
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        kv.set(`${parsed.groupId || '0'}:${parsed.key}`, parsed.value);
        json(200, { message: 'ok' });
      });
      return undefined;
    }
  }
  if (url.pathname === '/api/v1/files' && req.method === 'POST') {
    // 假图床：整份 multipart body 存为「图片字节」（下载时原样返回）。
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { chunks.push(c); size += c.length; });
    req.on('end', () => {
      const id = 'f' + (files.size + 1).toString(16).padStart(4, '0');
      files.set(id, Buffer.concat(chunks));
      json(200, { fileId: id });
    });
    return undefined;
  }
  const f = /^\/files\/([\w-]+)$/.exec(url.pathname);
  if (f && req.method === 'GET') {
    const buf = files.get(f[1]);
    if (!buf) return json(404, {});
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(buf);
    return undefined;
  }
  json(404, { error: 'not_found' });
});

let backendBase;
let home;
let kvHome;
let plugin;
let migrateStorage;
const db = fakePluginDb();
const ctx = { storage: db, storageVersion: 3, log: () => {}, legacy: { take: async () => null } };
const JWT = 'jwt-1';

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'nxkv-rt-e2e-'));
  kvHome = mkdtempSync(join(tmpdir(), 'nxkv-rt-kvhome-'));
  process.env.NX_KV_HOME = kvHome;

  await new Promise((r) => idpServer.listen(0, r));
  backendBase = `http://127.0.0.1:${idpServer.address().port}`;
  // 插件 server 的默认地址在模块加载时读环境变量——先设再 import。
  process.env.NX_RT_DEFAULT_BASE_URL = backendBase;
  plugin = (await import('../src/server/index.js')).default;
  migrateStorage = (await import('../src/server/store.js')).migrateStorage;
});

after(() => {
  idpServer.close();
  delete process.env.NX_KV_HOME;
  delete process.env.NX_RT_DEFAULT_BASE_URL;
  rmSync(home, { recursive: true, force: true });
  rmSync(kvHome, { recursive: true, force: true });
});

async function loginAgain() {
  await plugin.rpc.oidcCallback(ctx, {
    code: 'good-code',
    verifier: 'verifier-1',
    redirectUri: 'http://127.0.0.1:7877/plugins/nx-kv-rt/assets/oauth-callback.html',
  });
}

const rtUrl = (path, token) =>
  fetch(backendBase + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

async function seedEntry(title, text, withImage) {
  const groups = (await (await rtUrl('/api/v1/groups', JWT)).json()).data.groups;
  // 显式切到目标组：条目 CRUD 现在严格遵守传入/当前 groupId。
  await plugin.rpc.setGroup(ctx, { groupId: groups[0].id });
  let textFull = text;
  if (withImage) {
    const up = await plugin.rpc.uploadImage(ctx, {
      name: '截图.png',
      contentType: 'image/png',
      dataB64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    });
    // 贴图通道：编辑器把绝对地址写进正文，saveEntry 从正文提取 fileIds。
    textFull = `${text}\n\n![截图](${process.env.NX_RT_DEFAULT_BASE_URL}/files/${up.image.id})`;
  }
  const created = await plugin.rpc.saveEntry(ctx, { groupId: groups[0].id, title, text: textFull });
  return { entry: created.entry, groupId: groups[0].id };
}

test('未登录：status 未认证，调受保护接口一律 401 语义', async () => {
  assert.equal(migrateStorage(db, 0), 4);
  const st = await plugin.rpc.status(ctx);
  assert.equal(st.authed, false);
  assert.equal(st.baseUrl, backendBase);
  await assert.rejects(() => plugin.rpc.listEntries(ctx, { groupId: 1 }), /还没登录/);
  const res = await rtUrl('/api/v1/groups');
  assert.equal((await res.json()).code, 401);
});

test('OIDC 登录链：授权地址来自 devctr 下发 → 授权码换 devctr JWT → 直通 KV', async () => {
  const { url, clientId, issuer } = await plugin.rpc.oidcAuthorizeUrl(ctx, {
    redirectUri: 'http://127.0.0.1:7877/plugins/nx-kv-rt/assets/oauth-callback.html',
    state: 'st-1',
    challenge: 'ch-1',
  });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'http://idp.test/oauth2/auth');
  assert.equal(clientId, 'dev-ctr-hello');
  assert.equal(issuer, 'http://idp.test');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');

  const cb = await plugin.rpc.oidcCallback(ctx, {
    code: 'good-code',
    verifier: 'verifier-1',
    redirectUri: 'http://127.0.0.1:7877/plugins/nx-kv-rt/assets/oauth-callback.html',
  });
  assert.equal(cb.ok, true);
  assert.equal(cb.user, 'fakeuser');

  const st = await plugin.rpc.status(ctx);
  assert.equal(st.authed, true);
  assert.equal(st.user, 'fakeuser');
  assert.ok(st.groups.length >= 1);

  // devctr JWT 直通 KV：受保护接口 Bearer jwt-1 可用，坏 token 被 devctr 拒。
  const bad = await fetch(`${process.env.NX_RT_DEFAULT_BASE_URL}/api/v1/groups`, {
    headers: { authorization: 'Bearer jwt-bogus' },
  });
  assert.equal((await bad.json()).code, 401);
});

test('工作空间 CRUD：新建 → 改名 → 删除', async () => {
  const created = await plugin.rpc.createGroup(ctx, { name: '验收组' });
  assert.ok(created.group.id > 0);
  const renamed = await plugin.rpc.renameGroup(ctx, { groupId: created.group.id, name: '验收组改' });
  assert.equal(renamed.group.name, '验收组改');
  assert.equal((await plugin.rpc.deleteGroup(ctx, { groupId: created.group.id })).ok, true);
});

test('条目 CRUD + 贴图：saveEntry 新建/编辑 → prepare 图片落盘 → deleteEntry', async () => {
  const seeded = await seedEntry('【验收】md 条目', '# 标题\n\n正文', true);
  await plugin.rpc.setGroup(ctx, { groupId: seeded.groupId });
  const listed = await plugin.rpc.listEntries(ctx, { groupId: seeded.groupId, status: 'open' });
  assert.equal(listed.entries.some((e) => e.id === seeded.entry.id), true);

  const prepared = await plugin.rpc.prepare(ctx, { entryId: seeded.entry.id });
  assert.equal(prepared.title, '【验收】md 条目');
  assert.equal(prepared.images.length, 1);
  assert.ok(existsSync(prepared.images[0].path));
  assert.ok(readFileSync(prepared.images[0].path).length > 0);

  const edited = await plugin.rpc.saveEntry(ctx, {
    entryId: seeded.entry.id,
    groupId: seeded.groupId,
    title: '【验收】md 条目（改）',
    text: '改后正文',
  });
  assert.equal(edited.entry.title, '【验收】md 条目（改）');

  assert.equal((await plugin.rpc.deleteEntry(ctx, { entryId: seeded.entry.id })).ok, true);
  const after = await plugin.rpc.listEntries(ctx, { groupId: seeded.groupId, status: 'open' });
  assert.equal(after.entries.some((e) => e.id === seeded.entry.id), false);
});

test('markDone：open → done + note 回填；logout 清本机 JWT', async () => {
  const seeded = await seedEntry('先领再说', '', false);
  const done = await plugin.rpc.markDone(ctx, { entryId: seeded.entry.id, note: '已导入到本地队列「nx-kv」#42' });
  assert.equal(done.entry.status, 'done');
  assert.match(done.entry.doneNote, /#42/);
  const open = await plugin.rpc.listEntries(ctx, { groupId: seeded.groupId, status: 'open' });
  assert.equal(open.entries.some((e) => e.id === seeded.entry.id), false);

  await plugin.rpc.logout(ctx);
  const st = await plugin.rpc.status(ctx);
  assert.equal(st.authed, false);
});

test('reopenEntry：已完成退回待办（清 doneAt/note）', async () => {
  await loginAgain();
  const seeded = await seedEntry('退回验证', '', false);
  await plugin.rpc.markDone(ctx, { entryId: seeded.entry.id, note: '已领走' });
  const reopened = await plugin.rpc.reopenEntry(ctx, { entryId: seeded.entry.id });
  assert.equal(reopened.entry.status, 'open');
  assert.equal(reopened.entry.doneAt, '');
  assert.equal(reopened.entry.doneNote, '');
});

test('status 回落：记住的组不在可见列表时切到第一个可用组', async () => {
  await loginAgain();
  const { writeSettings, readSettings } = await import('../src/server/store.js');
  writeSettings(db, { groupId: 999999 });
  const st = await plugin.rpc.status(ctx);
  assert.notEqual(st.groupId, 999999);
  assert.equal(st.groupId, readSettings(db).groupId);
});

test('组隔离：不同 groupId 的 KV 命名空间互不可见', async () => {
  await loginAgain();
  const g = (await plugin.rpc.createGroup(ctx, { name: '隔离A' })).group;
  await plugin.rpc.setGroup(ctx, { groupId: g.id });
  await plugin.rpc.saveEntry(ctx, { groupId: g.id, title: '只在隔离A', text: 'x' });
  const inA = await plugin.rpc.listEntries(ctx, { groupId: g.id, status: 'open' });
  assert.equal(inA.entries.some((e) => e.title === '只在隔离A'), true);

  const g2 = (await plugin.rpc.createGroup(ctx, { name: '隔离B' })).group;
  await plugin.rpc.setGroup(ctx, { groupId: g2.id });
  const inB = await plugin.rpc.listEntries(ctx, { groupId: g2.id, status: 'all' });
  assert.equal(inB.entries.some((e) => e.title === '只在隔离A'), false);
});

test('编号不复用：完成后再新建，id 不与 done 冲突', async () => {
  await loginAgain();
  const groups = (await (await rtUrl('/api/v1/groups', JWT)).json()).data.groups;
  const gid = groups[0].id;
  await plugin.rpc.setGroup(ctx, { groupId: gid });
  const a = (await plugin.rpc.saveEntry(ctx, { groupId: gid, title: '编号A', text: '' })).entry;
  const b = (await plugin.rpc.saveEntry(ctx, { groupId: gid, title: '编号B', text: '' })).entry;
  assert.ok(b.id > a.id);
  await plugin.rpc.markDone(ctx, { entryId: b.id, note: '' });
  const c = (await plugin.rpc.saveEntry(ctx, { groupId: gid, title: '编号C', text: '' })).entry;
  assert.ok(c.id > b.id, `新 id ${c.id} 应大于已完成的 ${b.id}`);
  const all = (await plugin.rpc.listEntries(ctx, { groupId: gid, status: 'all' })).entries;
  assert.equal(new Set(all.map((e) => e.id)).size, all.length, '两列不应出现重复编号');
});

test('删除已完成条目可用（不 404）', async () => {
  const groups = (await (await rtUrl('/api/v1/groups', JWT)).json()).data.groups;
  const gid = groups[0].id;
  await plugin.rpc.setGroup(ctx, { groupId: gid });
  const e = (await plugin.rpc.saveEntry(ctx, { groupId: gid, title: '待删的完成条目', text: '' })).entry;
  await plugin.rpc.markDone(ctx, { entryId: e.id, note: '' });
  assert.equal((await plugin.rpc.deleteEntry(ctx, { entryId: e.id })).ok, true);
  const done = (await plugin.rpc.listEntries(ctx, { groupId: gid, status: 'done' })).entries;
  assert.equal(done.some((x) => x.id === e.id), false);
});

test('编辑条目时增删图片会同步 fileIds', async () => {
  const groups = (await (await rtUrl('/api/v1/groups', JWT)).json()).data.groups;
  const gid = groups[0].id;
  await plugin.rpc.setGroup(ctx, { groupId: gid });
  const e = (await plugin.rpc.saveEntry(ctx, { groupId: gid, title: '图片同步', text: '无图' })).entry;
  const up = await plugin.rpc.uploadImage(ctx, {
    name: 'x.png',
    contentType: 'image/png',
    dataB64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  });
  const withImg = await plugin.rpc.saveEntry(ctx, {
    entryId: e.id,
    groupId: gid,
    title: '图片同步',
    text: `带图

![x](${process.env.NX_RT_DEFAULT_BASE_URL}/files/${up.image.id})`,
  });
  assert.equal(withImg.entry.images.length, 1);
  const stripped = await plugin.rpc.saveEntry(ctx, { entryId: e.id, groupId: gid, title: '图片同步', text: '图删了' });
  assert.equal(stripped.entry.images.length, 0);
});

test('markDone 幂等：重复调用不产生重复 done 项', async () => {
  const groups = (await (await rtUrl('/api/v1/groups', JWT)).json()).data.groups;
  const gid = groups[0].id;
  await plugin.rpc.setGroup(ctx, { groupId: gid });
  const e = (await plugin.rpc.saveEntry(ctx, { groupId: gid, title: '幂等完成', text: '' })).entry;
  await plugin.rpc.markDone(ctx, { entryId: e.id, note: '' });
  await plugin.rpc.markDone(ctx, { entryId: e.id, note: '' });
  const done = (await plugin.rpc.listEntries(ctx, { groupId: gid, status: 'done' })).entries;
  assert.equal(done.filter((x) => x.id === e.id).length, 1);
});
