// 远程服务存储：node:sqlite 单文件库（~/.nx-kv-rt/rt.db，NX_RT_HOME 可改根目录）。
//
// 远程服务的唯一价值是「数据展示 + 快速共享」，所以表结构刻意最薄：
// 条目只有 open/done 两态，没有队列语义；图片落盘不进库（库只存元数据）。
import './quiet.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RtEntry, RtGroup, RtImage, RtTokenView } from '../shared/types.js';

export const SHARED_TOPIC = '共享任务';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function rtHomeFromEnv(): string {
  return process.env.NX_RT_HOME || join(homedir(), '.nx-kv-rt');
}

export class RtStore {
  readonly home: string;
  readonly db: DatabaseSync;

  constructor(home = rtHomeFromEnv()) {
    this.home = home;
    mkdirSync(home, { recursive: true });
    mkdirSync(join(home, 'images'), { recursive: true });
    this.db = new DatabaseSync(join(home, 'rt.db'));
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.migrate();
    // 空库给一个默认工作空间：全新部署开箱即用（重名幂等，见 addGroup）。
    if (this.listGroups().length === 0) this.addGroup('默认工作空间');
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS groups (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS entries (
        id         INTEGER PRIMARY KEY,
        group_id   INTEGER NOT NULL REFERENCES groups(id),
        topic      TEXT NOT NULL,
        title      TEXT NOT NULL,
        text       TEXT NOT NULL DEFAULT '',
        status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        done_at    TEXT NOT NULL DEFAULT '',
        done_note  TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS entry_images (
        id           TEXT PRIMARY KEY,
        -- 0 = 先传图后建条目的暂挂态（面板先传图、提交条目时才绑 entry_id）
        entry_id     INTEGER NOT NULL DEFAULT 0,
        name         TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size         INTEGER NOT NULL,
        ext          TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token      TEXT PRIMARY KEY,
        user       TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tokens (
        id           INTEGER PRIMARY KEY,
        name         TEXT NOT NULL,
        token_hash   TEXT NOT NULL UNIQUE,
        created_at   TEXT NOT NULL,
        last_used_at TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS oidc_states (
        state      TEXT PRIMARY KEY,
        verifier   TEXT NOT NULL,
        nonce      TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
    `);
  }

  // ─── groups ────────────────────────────────────────────────────────

  addGroup(name: string): RtGroup {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('group 名不能为空');
    const hit = this.db.prepare('SELECT id FROM groups WHERE name = ?').get(trimmed) as any;
    if (hit) throw new Error(`工作空间名「${trimmed}」已被占用`);
    const created = new Date().toISOString();
    const row = this.db
      .prepare('INSERT INTO groups (name, created_at) VALUES (?, ?) RETURNING id, name, created_at')
      .get(trimmed, created) as any;
    return { id: Number(row.id), name: String(row.name), createdAt: String(row.created_at) };
  }

  renameGroup(id: number, name: string): RtGroup {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('group 名不能为空');
    const clash = this.db.prepare('SELECT id FROM groups WHERE name = ? AND id != ?').get(trimmed, id) as any;
    if (clash) throw new Error(`工作空间名「${trimmed}」已被占用`);
    this.db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(trimmed, id);
    return this.groupOf(id)!;
  }

  /** 删除工作空间：组内还有条目时拒绝（数据展示是唯一价值，误删保护优先）。 */
  deleteGroup(id: number): void {
    const n = this.db.prepare('SELECT COUNT(*) AS c FROM entries WHERE group_id = ?').get(id) as any;
    if (Number(n.c) > 0) throw new Error(`工作空间内还有 ${n.c} 条条目，先清空再删除`);
    this.db.prepare('DELETE FROM groups WHERE id = ?').run(id);
  }

  listGroups(): RtGroup[] {
    const rows = this.db.prepare('SELECT id, name, created_at FROM groups ORDER BY id').all() as any[];
    return rows.map((r) => ({ id: Number(r.id), name: String(r.name), createdAt: String(r.created_at) }));
  }

  groupOf(id: number): RtGroup | null {
    const hit = this.db.prepare('SELECT id, name, created_at FROM groups WHERE id = ?').get(id) as any;
    return hit ? { id: Number(hit.id), name: String(hit.name), createdAt: String(hit.created_at) } : null;
  }

  // ─── entries ───────────────────────────────────────────────────────

  addEntry(input: { groupId: number; title: string; text: string; createdBy: string }): RtEntry {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `INSERT INTO entries (group_id, topic, title, text, status, created_by, created_at)
         VALUES (?, ?, ?, ?, 'open', ?, ?)
         RETURNING id`,
      )
      .get(input.groupId, SHARED_TOPIC, input.title, input.text, input.createdBy, now) as any;
    return this.entryOf(Number(row.id))!;
  }

  entryOf(id: number): RtEntry | null {
    const hit = this.db
      .prepare(
        `SELECT id, group_id, topic, title, text, status, created_by, created_at, done_at, done_note
         FROM entries WHERE id = ?`,
      )
      .get(id) as any;
    if (!hit) return null;
    return this.rowToEntry(hit);
  }

  listEntries(groupId: number, status?: 'open' | 'done'): RtEntry[] {
    const where = status ? 'WHERE group_id = ? AND status = ?' : 'WHERE group_id = ?';
    const params = status ? [groupId, status] : [groupId];
    const rows = this.db
      .prepare(
        `SELECT id, group_id, topic, title, text, status, created_by, created_at, done_at, done_note
         FROM entries ${where} ORDER BY id DESC`,
      )
      .all(...params) as any[];
    return rows.map((r) => this.rowToEntry(r));
  }

  updateEntry(id: number, patch: { title?: string; text?: string }): RtEntry | null {
    const cur = this.entryOf(id);
    if (!cur) return null;
    const title = patch.title !== undefined ? String(patch.title).trim() : cur.title;
    const text = patch.text !== undefined ? String(patch.text) : cur.text;
    if (!title) throw new Error('标题不能为空');
    this.db.prepare('UPDATE entries SET title = ?, text = ? WHERE id = ?').run(title, text, id);
    return this.entryOf(id);
  }

  deleteEntry(id: number): boolean {
    const hit = this.db.prepare('SELECT id FROM entries WHERE id = ?').get(id) as any;
    if (!hit) return false;
    this.db.prepare('DELETE FROM entries WHERE id = ?').run(id);
    return true;
  }

  markDone(id: number, note: string): RtEntry | null {
    this.db
      .prepare(`UPDATE entries SET status = 'done', done_at = ?, done_note = ? WHERE id = ? AND status = 'open'`)
      .run(new Date().toISOString(), String(note || ''), id);
    return this.entryOf(id);
  }

  private rowToEntry(r: any): RtEntry {
    const imgs = this.db
      .prepare('SELECT id, name, content_type, size FROM entry_images WHERE entry_id = ? ORDER BY rowid')
      .all(r.id) as any[];
    const images: RtImage[] = imgs.map((i) => ({
      id: String(i.id),
      name: String(i.name),
      contentType: String(i.content_type),
      size: Number(i.size),
    }));
    return {
      id: Number(r.id),
      groupId: Number(r.group_id),
      topic: String(r.topic),
      title: String(r.title),
      text: String(r.text),
      status: r.status === 'done' ? 'done' : 'open',
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
      doneAt: String(r.done_at),
      doneNote: String(r.done_note),
      images,
    };
  }

  // ─── images ────────────────────────────────────────────────────────

  addImageMeta(entryId: number, name: string, contentType: string, size: number, ext: string): string {
    const id = Array.from({ length: 3 }, () =>
      Math.floor(Math.random() * 0xffffffff)
        .toString(16)
        .padStart(8, '0'),
    ).join('');
    this.db
      .prepare('INSERT INTO entry_images (id, entry_id, name, content_type, size, ext) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, entryId, name, contentType, size, ext);
    return id;
  }

  attachImage(imageId: string, entryId: number): void {
    this.db.prepare('UPDATE entry_images SET entry_id = ? WHERE id = ?').run(entryId, imageId);
  }

  imageMeta(imageId: string): { entryId: number; name: string; contentType: string; ext: string } | null {
    const hit = this.db
      .prepare('SELECT entry_id, name, content_type, ext FROM entry_images WHERE id = ?')
      .get(imageId) as any;
    if (!hit) return null;
    return {
      entryId: Number(hit.entry_id),
      name: String(hit.name),
      contentType: String(hit.content_type),
      ext: String(hit.ext),
    };
  }

  imageFilePath(imageId: string, ext: string): string {
    return join(this.home, 'images', `${imageId}${ext || '.bin'}`);
  }

  // ─── sessions / tokens ─────────────────────────────────────────────

  createSession(user: string): { token: string; expiresAt: number } {
    const token = `rts_${Array.from({ length: 4 }, () =>
      Math.floor(Math.random() * 0xffffffff)
        .toString(16)
        .padStart(8, '0'),
    ).join('')}`;
    const now = Date.now();
    this.db
      .prepare('INSERT INTO sessions (token, user, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(token, user, now, now + SESSION_TTL_MS);
    return { token, expiresAt: now + SESSION_TTL_MS };
  }

  sessionUser(token: string): string | null {
    const hit = this.db.prepare('SELECT user, expires_at FROM sessions WHERE token = ?').get(token) as any;
    if (!hit) return null;
    if (Number(hit.expires_at) < Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    return String(hit.user);
  }

  deleteSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  createToken(name: string, tokenHash: string): number {
    const row = this.db
      .prepare('INSERT INTO tokens (name, token_hash, created_at) VALUES (?, ?, ?) RETURNING id')
      .get(String(name || '未命名'), tokenHash, new Date().toISOString()) as any;
    return Number(row.id);
  }

  /** PAT 鉴权：命中返回用户名占位并顺带刷新 last_used（异步写不阻塞判定）。 */
  userByToken(token: string): string | null {
    const hash = sha256Hex(token);
    const hit = this.db.prepare('SELECT id, name, last_used_at FROM tokens WHERE token_hash = ?').get(hash) as any;
    if (!hit) return null;
    if (String(hit.last_used_at || '') === '') {
      this.db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), hit.id);
    }
    return `token:${hit.name}`;
  }

  listTokens(): RtTokenView[] {
    const rows = this.db.prepare('SELECT id, name, created_at, last_used_at FROM tokens ORDER BY id DESC').all() as any[];
    return rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      masked: `…${String(r.id).padStart(2, '0')}`,
      createdAt: String(r.created_at),
      lastUsedAt: String(r.last_used_at),
    }));
  }

  deleteToken(id: number): void {
    this.db.prepare('DELETE FROM tokens WHERE id = ?').run(id);
  }

  // ─── oidc 流程暂存 ─────────────────────────────────────────────────

  saveOidcState(state: string, verifier: string, nonce: string): void {
    this.db
      .prepare('INSERT INTO oidc_states (state, verifier, nonce, created_at) VALUES (?, ?, ?, ?)')
      .run(state, verifier, nonce, Date.now());
    // 顺手清 10 分钟前的残留，防表膨胀。
    this.db.prepare('DELETE FROM oidc_states WHERE created_at < ?').run(Date.now() - 10 * 60 * 1000);
  }

  takeOidcState(state: string): { verifier: string; nonce: string } | null {
    const hit = this.db
      .prepare('SELECT verifier, nonce FROM oidc_states WHERE state = ?')
      .get(state) as any;
    if (!hit) return null;
    this.db.prepare('DELETE FROM oidc_states WHERE state = ?').run(state);
    return { verifier: String(hit.verifier), nonce: String(hit.nonce) };
  }

  close(): void {
    this.db.close();
  }
}

import { createHash } from 'node:crypto';

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}
