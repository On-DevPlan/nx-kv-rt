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

/** 加列：只在「列已存在」时静默，其它错误必须抛出（否则版本记了但列没建）。 */
function addColumn(db: PluginDb, name: string, decl: string): void {
  try {
    db.exec(`ALTER TABLE plugin_nx_kv_rt_settings ADD COLUMN ${name} ${decl}`);
  } catch (e) {
    if (!/duplicate column|already exists/i.test(String((e as Error)?.message || e))) throw e;
  }
}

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
    addColumn(db, 'user', "TEXT NOT NULL DEFAULT ''");
  }
  // v2/v3：登录态演进为 devctr JWT；refresh/expires 列退役（保留列体面，不再读写）。
  if (fromVersion < 3) {
    addColumn(db, 'refresh_token', "TEXT NOT NULL DEFAULT ''");
    addColumn(db, 'expires_at', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'user', "TEXT NOT NULL DEFAULT ''");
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
  const changed = db.run(
    `UPDATE plugin_nx_kv_rt_settings
     SET base_url = ?, token = ?, user = ?, group_id = ?, updated_at = ?
     WHERE id = 1`,
    [next.baseUrl, next.token, next.user, next.groupId, new Date().toISOString()],
  );
  if (!changed || !Number(changed.changes)) {
    db.run(
      `INSERT INTO plugin_nx_kv_rt_settings (id, base_url, token, user, group_id, updated_at)
       VALUES (1, ?, ?, ?, ?, ?)`,
      [next.baseUrl, next.token, next.user, next.groupId, new Date().toISOString()],
    );
  }
  return next;
}

/** 实际生效的服务地址：用户覆盖优先，否则写死的默认地址。 */
export function effectiveBaseUrl(settings: RtSettings): string {
  return settings.baseUrl || defaultBaseUrl();
}
