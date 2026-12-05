// 插件自有设置表（表名 plugin_nx_kv_rt_*，宿主只记版本号）。
import type { PluginDb } from 'nx-kv/plugin-sdk';

export function defaultBaseUrl(): string {
  return process.env.NX_RT_DEFAULT_BASE_URL || 'http://47.110.80.47:8988';
}
export const STORAGE_VERSION = 4;

export interface RtSettings {
  /** 远程服务地址；留空 = 用写死的默认地址（devctr KV）。 */
  baseUrl: string;
  /** devctr JWT（OIDC 统一登录 → 授权码交给 devctr 换来）。 */
  token: string;
  /** 登录者展示名（devctr 回调回填）。 */
  user: string;
  /** 当前工作空间（devctr 组 id；0 = 未选） */
  groupId: number;
}

const DEFAULTS: RtSettings = { baseUrl: '', token: '', user: '', groupId: 0 };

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
  // v4：补登录者展示名列（v3 曾漏建，独立成版避免已升级的库跳过）。
  if (fromVersion < 4) {
    try {
      db.exec("ALTER TABLE plugin_nx_kv_rt_settings ADD COLUMN user TEXT NOT NULL DEFAULT ''");
    } catch {
      // 列已存在时忽略。
    }
  }
  // v2/v3：登录态演进为 devctr JWT；refresh/expires 列退役（保留列体面，不再读写）。
  if (fromVersion < 3) {
    try {
      db.exec("ALTER TABLE plugin_nx_kv_rt_settings ADD COLUMN refresh_token TEXT NOT NULL DEFAULT ''");
      db.exec('ALTER TABLE plugin_nx_kv_rt_settings ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0');
    } catch {
      // 列已存在时忽略。
    }
    try {
      db.exec("ALTER TABLE plugin_nx_kv_rt_settings ADD COLUMN user TEXT NOT NULL DEFAULT ''");
    } catch {
      // 列已存在时忽略。
    }
  }
  return STORAGE_VERSION;
}

export function readSettings(db: PluginDb): RtSettings {
  const row = db.get(
    'SELECT base_url, token, user, group_id FROM plugin_nx_kv_rt_settings WHERE id = 1',
  ) as any;
  if (!row) return { ...DEFAULTS };
  return {
    baseUrl: String(row.base_url || '').replace(/\/+$/, ''),
    token: String(row.token || ''),
    user: String(row.user || ''),
    groupId: Number(row.group_id || 0),
  };
}

export function writeSettings(db: PluginDb, patch: Partial<RtSettings>): RtSettings {
  const next = { ...readSettings(db), ...patch };
  db.run(
    `UPDATE plugin_nx_kv_rt_settings
     SET base_url = ?, token = ?, user = ?, group_id = ?, updated_at = ?
     WHERE id = 1`,
    [next.baseUrl, next.token, next.user, next.groupId, new Date().toISOString()],
  );
  return next;
}

/** 实际生效的服务地址：用户覆盖优先，否则写死的默认地址。 */
export function effectiveBaseUrl(settings: RtSettings): string {
  return settings.baseUrl || defaultBaseUrl();
}
