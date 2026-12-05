// 插件自有设置表（表名 plugin_nx_kv_rt_*，宿主只记版本号）。
import type { PluginDb } from 'nx-kv/plugin-sdk';

export const STORAGE_VERSION = 1;

export interface RtSettings {
  /** 远程服务地址（如 http://47.x.x.x:8910） */
  baseUrl: string;
  /** 接入令牌（PAT，rt 面板或 `nx-kv-rt token add` 签发） */
  token: string;
  /** 当前工作空间（rt 侧 group id；0 = 未选） */
  groupId: number;
}

const DEFAULTS: RtSettings = { baseUrl: '', token: '', groupId: 0 };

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
  return STORAGE_VERSION;
}

export function readSettings(db: PluginDb): RtSettings {
  const row = db.get('SELECT base_url, token, group_id FROM plugin_nx_kv_rt_settings WHERE id = 1') as any;
  if (!row) return { ...DEFAULTS };
  return {
    baseUrl: String(row.base_url || '').replace(/\/+$/, ''),
    token: String(row.token || ''),
    groupId: Number(row.group_id || 0),
  };
}

export function writeSettings(db: PluginDb, patch: Partial<RtSettings>): RtSettings {
  const next = { ...readSettings(db), ...patch };
  db.run(
    `UPDATE plugin_nx_kv_rt_settings
     SET base_url = ?, token = ?, group_id = ?, updated_at = ?
     WHERE id = 1`,
    [next.baseUrl, next.token, next.groupId, new Date().toISOString()],
  );
  return next;
}
