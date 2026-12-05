// 插件自有设置表（表名 plugin_nx_kv_rt_*，宿主只记版本号）。
import type { PluginDb } from 'nx-kv/plugin-sdk';
import { DEFAULT_BASE_URL } from './oidc.js';

export const STORAGE_VERSION = 2;

export interface RtSettings {
  /** 远程服务地址；留空 = 用写死的默认地址。 */
  baseUrl: string;
  /** goah access_token（OIDC 统一登录换来的）。 */
  token: string;
  /** goah refresh_token（有则自动续期）。 */
  refreshToken: string;
  /** access_token 到期时间（毫秒）；0 = 未声明。 */
  expiresAt: number;
  /** 当前工作空间（rt 侧 group id；0 = 未选） */
  groupId: number;
}

const DEFAULTS: RtSettings = { baseUrl: '', token: '', refreshToken: '', expiresAt: 0, groupId: 0 };

export function migrateStorage(db: PluginDb, fromVersion: number): number {
  if (fromVersion < 1) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS plugin_nx_kv_rt_settings (
        id        INTEGER PRIMARY KEY CHECK (id = 1),
        base_url  TEXT NOT NULL DEFAULT '',
        token     TEXT NOT NULL DEFAULT '',
        group_id  INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT ''
      )
    `);
    db.exec("INSERT OR IGNORE INTO plugin_nx_kv_rt_settings (id, updated_at) VALUES (1, '')");
  }
  // v2：OIDC 统一登录带来的 refresh_token / 到期时间（原来 PAT 时代只有 token 一列）。
  if (fromVersion < 2) {
    try {
      db.exec("ALTER TABLE plugin_nx_kv_rt_settings ADD COLUMN refresh_token TEXT NOT NULL DEFAULT ''");
      db.exec('ALTER TABLE plugin_nx_kv_rt_settings ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0');
    } catch {
      // 列已存在（重复迁移 / 手工改过表）时忽略。
    }
  }
  return STORAGE_VERSION;
}

export function readSettings(db: PluginDb): RtSettings {
  const row = db.get(
    'SELECT base_url, token, refresh_token, expires_at, group_id FROM plugin_nx_kv_rt_settings WHERE id = 1',
  ) as any;
  if (!row) return { ...DEFAULTS };
  return {
    baseUrl: String(row.base_url || '').replace(/\/+$/, ''),
    token: String(row.token || ''),
    refreshToken: String(row.refresh_token || ''),
    expiresAt: Number(row.expires_at || 0),
    groupId: Number(row.group_id || 0),
  };
}

export function writeSettings(db: PluginDb, patch: Partial<RtSettings>): RtSettings {
  const next = { ...readSettings(db), ...patch };
  db.run(
    `UPDATE plugin_nx_kv_rt_settings
     SET base_url = ?, token = ?, refresh_token = ?, expires_at = ?, group_id = ?, updated_at = ?
     WHERE id = 1`,
    [next.baseUrl, next.token, next.refreshToken, next.expiresAt, next.groupId, new Date().toISOString()],
  );
  return next;
}

/** 实际生效的服务地址：用户覆盖优先，否则写死的默认地址。 */
export function effectiveBaseUrl(settings: RtSettings): string {
  return settings.baseUrl || DEFAULT_BASE_URL;
}
