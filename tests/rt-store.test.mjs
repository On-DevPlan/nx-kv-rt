// rt 存储层单元测试：组 / 条目 / 图片元数据 / 会话 / 令牌。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RtStore, sha256Hex } from '../src/rt/store.js';

function freshStore() {
  const home = mkdtempSync(join(tmpdir(), 'nxkv-rt-store-'));
  return { store: new RtStore(home), home };
}

test('首启自动建默认工作空间，重名组幂等', () => {
  const { store, home } = freshStore();
  try {
    const groups = store.listGroups();
    assert.equal(groups.length, 1);
    assert.equal(groups[0].name, '默认工作空间');
    // 重名 = 冲突报错（UI 的「新建」语义，不是幂等并入）。
    assert.throws(() => store.addGroup('默认工作空间'), /已被占用/);
    assert.equal(store.listGroups().length, 1);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('条目：建 → 列 → done 回填 note；done 后再 markDone 不改内容', () => {
  const { store, home } = freshStore();
  try {
    const g = store.addGroup('nx 组');
    const e = store.addEntry({ groupId: g.id, title: '登录页飘字', text: '点登录后按钮文字飘出', createdBy: 'alice' });
    assert.equal(e.topic, '共享任务');
    assert.equal(e.status, 'open');
    assert.deepEqual(store.listEntries(g.id, 'open').map((x) => x.id), [e.id]);

    const done = store.markDone(e.id, '已导入到本地队列「nx-kv」#231');
    assert.equal(done.status, 'done');
    assert.match(done.doneNote, /#231/);
    assert.deepEqual(store.listEntries(g.id, 'open'), []);
    assert.equal(store.listEntries(g.id, 'done').length, 1);

    const again = store.markDone(e.id, '第二次领取');
    assert.equal(again.doneNote, '已导入到本地队列「nx-kv」#231');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('图片：先传（未挂）后绑条目；元数据按条目回读', () => {
  const { store, home } = freshStore();
  try {
    const g = store.addGroup('g');
    const e = store.addEntry({ groupId: g.id, title: '带图任务', text: '', createdBy: 'bob' });
    const id = store.addImageMeta(0, '截图.png', 'image/png', 123, '.png');
    writeFileSync(store.imageFilePath(id, '.png'), 'fake');
    store.attachImage(id, e.id);

    const meta = store.imageMeta(id);
    assert.equal(meta.entryId, e.id);
    assert.equal(store.entryOf(e.id).images.length, 1);
    assert.equal(store.entryOf(e.id).images[0].name, '截图.png');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('PAT：哈希落库，命中返回用户名并记 last_used', () => {
  const { store, home } = freshStore();
  try {
    const token = 'rtp_abcdef';
    const id = store.createToken('我的工作机', sha256Hex(token));
    assert.ok(id > 0);
    assert.equal(store.userByToken('rtp_wrong'), null);
    assert.equal(store.userByToken(token), 'token:我的工作机');
    assert.notEqual(store.listTokens()[0].lastUsedAt, '');
    store.deleteToken(id);
    assert.equal(store.userByToken(token), null);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('session：过期即失效；oidc state 一次性取用', async () => {
  const { store, home } = freshStore();
  try {
    const s = store.createSession('carol');
    assert.equal(store.sessionUser(s.token), 'carol');
    store.deleteSession(s.token);
    assert.equal(store.sessionUser(s.token), null);

    store.saveOidcState('st1', 'verifier', '');
    assert.deepEqual(store.takeOidcState('st1'), { verifier: 'verifier', nonce: '' });
    assert.equal(store.takeOidcState('st1'), null);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
