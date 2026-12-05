// 插件 server 半侧 ↔ rt 服务 的进程内端到端：
// 起 dev 模式 rt 服务 → 签 PAT → 插件 rpc configure/prepare/markDone 全链。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startRtServer } from '../src/rt/server.js';
import { sha256Hex } from '../src/rt/store.js';
import plugin from '../src/server/index.js';
import { migrateStorage } from '../src/server/store.js';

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

let rt;
let home;
let kvHome;
let pat;
const db = fakePluginDb();
const ctx = { storage: db, storageVersion: 1, log: () => {}, legacy: { take: async () => null } };

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'nxkv-rt-e2e-'));
  kvHome = mkdtempSync(join(tmpdir(), 'nxkv-rt-kvhome-'));
  process.env.NX_KV_HOME = kvHome;
  rt = await startRtServer({ port: 0, home, authMode: 'dev' });
  const port = rt.server.address().port;
  ctx.storage = db;
  process.env.RT_BASE_URL = `http://localhost:${port}`;

  // dev 登录拿 session → 签 PAT（与面板签发的路径一致）。
  const login = await fetch(`http://localhost:${port}/api/dev/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'e2e' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const tok = await (
    await fetch(`http://localhost:${port}/api/tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'e2e-token' }),
    })
  ).json();
  pat = tok.token;
});

after(() => {
  rt.close();
  delete process.env.NX_KV_HOME;
  rmSync(home, { recursive: true, force: true });
  rmSync(kvHome, { recursive: true, force: true });
});

function rtUrl(path) {
  return process.env.RT_BASE_URL + path;
}

async function seedEntry(title, text, withImage) {
  const groups = (await (await fetch(rtUrl('/api/groups'), { headers: { authorization: `Bearer ${pat}` } })).json()).groups;
  const imageIds = [];
  if (withImage) {
    const up = await (
      await fetch(rtUrl('/api/images'), {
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
    await fetch(rtUrl('/api/entries'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${pat}` },
      body: JSON.stringify({ groupId: groups[0].id, title, text, imageIds }),
    })
  ).json();
  return { entry: created.entry, groupId: groups[0].id };
}

test('插件生命周期：迁移 → 未配置提示 → configure 校验并保存 → status 已登录', async () => {
  assert.equal(migrateStorage(db, 0), 1);
  const st0 = await plugin.rpc.status(ctx);
  assert.equal(st0.configured, false);

  const base = process.env.RT_BASE_URL;
  const configured = await plugin.rpc.configure(ctx, { baseUrl: base, token: pat });
  assert.equal(configured.ok, true);
  assert.equal(configured.user, 'token:e2e-token');
  assert.ok(configured.groups.length >= 1);

  const st1 = await plugin.rpc.status(ctx);
  assert.equal(st1.authed, true);
  assert.ok(st1.groupId > 0);

  // 坏令牌要被 configure 当场拦下。
  await assert.rejects(
    () => plugin.rpc.configure(ctx, { baseUrl: base, token: 'rtp_bad' }),
    /令牌无效/,
  );

  // 裸地址（无协议前缀）自动按 http 补全；注意不会落库覆盖已保存的好配置。
  const bare = process.env.RT_BASE_URL.replace(/^https?:\/\//, '');
  const configuredBare = await plugin.rpc.configure(ctx, { baseUrl: bare, token: pat });
  assert.equal(configuredBare.ok, true);
  const stBare = await plugin.rpc.status(ctx);
  assert.equal(stBare.baseUrl, base);
});

test('prepare：拉远程条目并把图片落到本地 attachments/rt/<id>/', async () => {
  const { entry } = await seedEntry('登录页面飘字', '点登录后按钮文字飘出，截图见附件', true);
  await plugin.rpc.setGroup(ctx, { groupId: entry.groupId });
  const data = await plugin.rpc.listEntries(ctx, {});
  assert.equal(data.entries.some((e) => e.id === entry.id), true);

  const prepared = await plugin.rpc.prepare(ctx, { entryId: entry.id });
  assert.equal(prepared.title, '登录页面飘字');
  assert.equal(prepared.body, '点登录后按钮文字飘出，截图见附件');
  assert.equal(prepared.images.length, 1);
  assert.ok(existsSync(prepared.images[0].path), prepared.images[0].path);
  const onDisk = readFileSync(prepared.images[0].path);
  assert.equal(onDisk.length, Buffer.from('\x89PNG\r\n\x1a\nfake-image-bytes').length);
});

test('markDone：带 note 回填，之后 listEntries(open) 不再返回它', async () => {
  const { entry } = await seedEntry('图标间距不一致', '导航图标左右间距差 2px', false);
  const done = await plugin.rpc.markDone(ctx, { entryId: entry.id, note: '已导入到本地队列「nx-kv」#42' });
  assert.equal(done.entry.status, 'done');
  assert.match(done.entry.doneNote, /#42/);
  const open = (await plugin.rpc.listEntries(ctx, { status: 'open' })).entries;
  assert.equal(open.some((e) => e.id === entry.id), false);
  const dones = (await plugin.rpc.listEntries(ctx, { status: 'done' })).entries;
  assert.equal(dones.some((e) => e.id === entry.id), true);
});

test('prepare 已被领取的条目 → 明确报 404 语义', async () => {
  const { entry } = await seedEntry('先领再说', '', false);
  await plugin.rpc.markDone(ctx, { entryId: entry.id, note: '别人领了' });
  await assert.rejects(() => plugin.rpc.prepare(ctx, { entryId: entry.id }), /不存在或已被领取/);
});
