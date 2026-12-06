// 远程层：devctr 后端的 KV 模块（47.110.80.47:8988），不做任何本地服务。
//
// 口径（对齐 devctr 契约与快照期 todo 模块的硬约定）：
// · 信封 HTTP 恒 200，成败看 body.code（0 = 成功）；鉴权 Bearer devctr JWT。
// · 共享条目住在 KV 的 todo:open / todo:done 里，主题固定「共享任务」，
//   与个人清单共存于同一份 todo 数据（Flutter 端/旧客户端零成本可见）。
// · id 分配扫「待办 + 冻结」；topic 写入与 todo:topics 联动（先主数据后辅助）。
// · 登录 = OIDC 统一登录（goah）→ 授权码 POST 给 devctr 换本系统 JWT；
//   JWT 过期/失效一律清登录态回登录按钮。
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PluginDb } from 'nx-kv/plugin-sdk';
import type { RtEntry, RtGroup, RtWhoami } from '../shared/types.js';
import { effectiveBaseUrl, readSettings, type RtSettings } from './store.js';

const TIMEOUT_MS = 20000;

// KV 是整表读改写：同组写操作在进程内串行，避免并发覆盖（跨客户端仍无锁，见 README）。
const writes = new Map<string, Promise<unknown>>();
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = writes.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  writes.set(key, next.catch(() => undefined));
  return next;
}

export class RtRemoteError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface DevctrOidcConfig {
  enabled: boolean;
  issuer: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  authorizationEndpoint: string;
  endSessionEndpoint: string;
  idpAvailable: boolean;
  idpError?: string;
}

/** 发起统一登录所需的公开参数（devctr 下发，插件不硬编码 issuer/client_id）。 */
export async function oidcConfigOf(baseUrl: string): Promise<DevctrOidcConfig> {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/v1/user/oidc/config`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new RtRemoteError(res.status, `OIDC 配置获取失败（HTTP ${res.status}）`);
  const envelope = (await res.json()) as { code?: number; data?: DevctrOidcConfig };
  if (envelope.code !== 0 || !envelope.data) throw new RtRemoteError(res.status, 'OIDC 配置响应异常');
  return envelope.data;
}

export interface DevctrIdentity {
  token: string;
  userId: number;
  /** 展示名：昵称 > 用户名 > 邮箱。 */
  user: string;
}

/** 授权码 → devctr 本系统 JWT（由 devctr 完成与 goah 的令牌交换）。 */
export async function exchangeByDevctr(input: {
  baseUrl: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<DevctrIdentity> {
  const res = await fetch(`${input.baseUrl.replace(/\/+$/, '')}/api/v1/user/oidc/callback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: input.code, codeVerifier: input.codeVerifier, redirectUri: input.redirectUri }),
    signal: AbortSignal.timeout(15000),
  });
  const envelope = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { token?: string; userId?: number; nickname?: string; username?: string; email?: string };
  };
  if (!res.ok || envelope.code !== 0 || !envelope.data?.token) {
    throw new RtRemoteError(res.status, String(envelope.message || `OIDC 换 JWT 失败（HTTP ${res.status}）`));
  }
  const d = envelope.data!;
  return {
    token: d.token!,
    userId: Number(d.userId || 0),
    user: String(d.nickname || d.username || d.email || `用户${d.userId}`),
  };
}

export class RtClient {
  readonly settings: RtSettings;

  /** overrides 用于「保存前先拿候选配置试连」——不落库就能校验。 */
  constructor(db: PluginDb, overrides: Partial<RtSettings> = {}) {
    const base = readSettings(db);
    this.settings = { ...base, baseUrl: effectiveBaseUrl(base), ...overrides };
  }

  get configured(): boolean {
    return !!this.settings.token;
  }

  /** devctr 信封调用：HTTP 恒 200（网关类 4xx/5xx 除外），成败看 code。 */
  private async call<T>(path: string, init?: RequestInit & { json?: unknown; form?: FormData }): Promise<T> {
    if (!this.settings.token) throw new RtRemoteError(401, '还没登录（点「OIDC 统一登录」）');
    const headers: Record<string, string> = { authorization: `Bearer ${this.settings.token}` };
    let body: string | FormData | undefined;
    if (init?.form) {
      body = init.form; // multipart 的 content-type（含 boundary）交给 fetch 生成
    } else if (init?.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.json);
    }
    const method = init?.method || (body !== undefined ? 'POST' : 'GET');
    let res: Response;
    try {
      res = await fetch(this.settings.baseUrl + path, {
        ...init,
        method,
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new RtRemoteError(0, `连不上远程服务 ${this.settings.baseUrl}: ${String((e as Error)?.message || e)}`);
    }
    const envelope = (await res.json().catch(() => null)) as { code?: number; message?: string; data?: unknown } | null;
    // devctr 可能对某些接口回 2xx 空 body（如 DELETE）：这是成功，不是错误。
    if (res.ok && (!envelope || envelope.code === undefined)) {
      return (envelope && (envelope.data ?? null)) as T;
    }
    const code = envelope?.code ?? res.status;
    if (code !== 0) {
      // 鉴权类：HTTP 401 或业务码（含 xxx01 这类子码）
      const isAuth = res.status === 401 || code === 401 || code === 403 || /unauthor/i.test(String(envelope?.message || ''));
      throw new RtRemoteError(isAuth ? 401 : code, String(envelope?.message || `后端 code=${code}`));
    }
    return (envelope?.data ?? null) as T;
  }

  // ─── 身份 ─────────────────────────────────────────────────────────

  async whoami(): Promise<RtWhoami> {
    const info = (await this.call<Record<string, unknown>>('/api/v1/user/info')) as Record<string, unknown>;
    return {
      mode: 'oidc',
      authed: true,
      user: String(info.nickname || info.username || info.email || this.settings.user || ''),
      via: 'token',
    };
  }

  // ─── 工作空间（devctr 组，服务端本就支持 CRUD）────────────────────

  async groups(): Promise<RtGroup[]> {
    const d = await this.call<{ groups: Array<Record<string, unknown>> }>('/api/v1/groups');
    return (d.groups || []).map((g) => ({
      id: Number(g.id),
      name: String(g.name),
      createdAt: String(g.createdAt || ''),
      members: Number(g.memberCount || 0) || undefined,
    }));
  }

  async createGroup(name: string): Promise<RtGroup> {
    const d = await this.call<{ group: Record<string, unknown> }>('/api/v1/groups', { json: { name } });
    const g = (d.group || {}) as Record<string, unknown>;
    return { id: Number(g.id), name: String(g.name || name), createdAt: String(g.createdAt || '') };
  }

  async renameGroup(groupId: number, name: string): Promise<RtGroup> {
    const d = await this.call<{ group?: Record<string, unknown> }>(`/api/v1/groups/${groupId}`, {
      method: 'PATCH',
      json: { name },
    });
    const g = (d.group || { id: groupId, name }) as Record<string, unknown>;
    return { id: Number(g.id || groupId), name: String(g.name || name), createdAt: String(g.createdAt || '') };
  }

  async deleteGroup(groupId: number): Promise<void> {
    await this.call<unknown>(`/api/v1/groups/${groupId}`, { method: 'DELETE' });
  }

  // ─── todo KV 数据层（共享条目，主题固定「共享任务」）──────────────

  /** 当前工作空间 = devctr 组的 KV 命名空间（groupId 维度，组间互不可见）。 */
  private scopeQueryOf(groupId?: number): string {
    const gid = groupId ?? this.settings.groupId;
    return gid ? `?groupId=${gid}` : '';
  }

  /** 组内写操作串行化：KV 是整表读改写，并发会互相覆盖。 */
  private lockOf(groupId?: number): string {
    return `${this.settings.baseUrl}|${groupId ?? this.settings.groupId}`;
  }

  private async kvGet(key: string, groupId?: number): Promise<unknown | null> {
    let d: { value?: string } | null;
    try {
      d = await this.call<{ value?: string } | null>(`/api/v1/kv/${encodeURIComponent(key)}${this.scopeQueryOf(groupId)}`);
    } catch (e) {
      // 组内首次使用：devctr 对不存在的 key 回业务错误，语义上就是「空清单」。
      if (e instanceof RtRemoteError && /not\s*found|不存在/i.test(e.message)) return null;
      throw e;
    }
    if (!d || d.value === undefined || d.value === null) return null;
    try {
      return JSON.parse(String(d.value));
    } catch {
      return String(d.value);
    }
  }

  private kvSet(key: string, value: unknown, groupId?: number): Promise<void> {
    const gid = groupId ?? this.settings.groupId;
    return this.call<{ message?: string }>('/api/v1/kv', {
      json: { key, value: JSON.stringify(value), ...(gid ? { groupId: gid } : {}) },
    }).then(() => undefined);
  }

  private async listRaw(key: string, groupId?: number): Promise<any[]> {
    const v = await this.kvGet(key, groupId);
    return Array.isArray(v) ? (v as any[]) : [];
  }

  /** 共享条目：todo:open / todo:done 里 topic=「共享任务」的那部分。 */
  async entries(groupId?: number, status?: 'open' | 'done'): Promise<RtEntry[]> {
    // 只要一列时不做跨列去重，少读一次 KV（也避免另一列读失败牵连本列）。
    if (status === 'open' || status === 'done') {
      const list = await this.listRaw(status === 'open' ? 'todo:open' : 'todo:done', groupId);
      return list
        .filter((t) => String(t.topic || '') === '共享任务')
        .map((t) => this.toEntry(t, status));
    }
    const [open, done] = await Promise.all([
      this.listRaw('todo:open', groupId),
      this.listRaw('todo:done', groupId),
    ]);
    const pick = (list: any[], st: 'open' | 'done') =>
      list.filter((t) => String(t.topic || '') === '共享任务').map((t) => this.toEntry(t, st));
    const doneList = pick(done, 'done');
    const doneIds = new Set(doneList.map((e) => e.id));
    // 写中断可能让同一条目同时出现在两列：以 done 为准去重。
    const openList = pick(open, 'open').filter((e) => !doneIds.has(e.id));
    if (status === 'open') return openList;
    if (status === 'done') return doneList;
    return [...openList, ...doneList];
  }

  /** 新建：todo:open 追加（id 扫 open+done+freeze，避免复用已完成条目的编号）。 */
  async addEntry(input: {
    groupId: number;
    title: string;
    text: string;
    createdBy: string;
    fileIds?: string[];
  }): Promise<RtEntry> {
    return withLock(this.lockOf(input.groupId), async () => {
      const [open, done, freeze] = await Promise.all([
        this.listRaw('todo:open', input.groupId),
        this.listRaw('todo:done', input.groupId),
        this.listRaw('todo:freeze', input.groupId),
      ]);
      const maxId = Math.max(0, ...[...open, ...done, ...freeze].map((t) => Number(t.id) || 0));
      const task = {
        id: maxId + 1,
        topic: '共享任务',
        // 兼容旧客户端（它们只认 text）；我们自己的列表用 title/body 富字段。
        text: `【${input.title}】${input.text ? '\n\n' + input.text : ''}`,
        title: input.title,
        body: input.text,
        createdAt: dartNow(),
        doneAt: '',
        note: '',
        frozenAt: '',
        createdBy: input.createdBy,
        fileIds: input.fileIds || [],
      };
      await this.kvSet('todo:open', [...open, task], input.groupId);
      // 契约：主数据成功后才补 topics（失败只影响候选展示，条目本身不丢）。
      try {
        const topics = await this.listRaw('todo:topics', input.groupId);
        if (!topics.map((t) => String(t.name ?? t)).includes('共享任务')) {
          await this.kvSet('todo:topics', [...topics, '共享任务'], input.groupId);
        }
      } catch {
        // topics 写失败不回滚主数据
      }
      return this.toEntry(task, 'open');
    });
  }

  /** 编辑：只改 open 里 ours 的 title/body/text/fileIds。 */
  saveEntry(input: {
    entryId?: number;
    groupId: number;
    title: string;
    text: string;
    createdBy?: string;
  }): Promise<RtEntry> {
    // 条目引用的图片 = 正文里 /files/<id> 的出现（贴图通道写入的绝对地址）。
    const fileIds = Array.from(input.text.matchAll(/\/files\/([\w.-]+)/g)).map((m) => m[1]!);
    if (input.entryId) {
      return this.updateEntry(input.entryId, { title: input.title, text: input.text, fileIds }, input.groupId).then(
        (r) => {
          if (!r) throw new RtRemoteError(404, `远程条目 #${input.entryId} 不存在`);
          return r;
        },
      );
    }
    return this.addEntry({
      groupId: input.groupId,
      title: input.title,
      text: input.text,
      createdBy: input.createdBy || 'shared',
      fileIds,
    });
  }

  async deleteEntry(id: number, groupId?: number): Promise<boolean> {
    return this.removeEntry(id, groupId);
  }

  async updateEntry(
    id: number,
    patch: { title?: string; text?: string; fileIds?: string[] },
    groupId?: number,
  ): Promise<RtEntry | null> {
    return withLock(this.lockOf(groupId), async () => {
      const open = await this.listRaw('todo:open', groupId);
      const idx = open.findIndex((t) => Number(t.id) === id && String(t.topic || '') === '共享任务');
      if (idx < 0) return null;
      const cur = open[idx]!;
      const title = patch.title !== undefined ? String(patch.title).trim() : String(cur.title ?? cur.text ?? '');
      const body = patch.text !== undefined ? String(patch.text) : String(cur.body ?? '');
      if (!title) throw new RtRemoteError(400, '标题不能为空');
      open[idx] = {
        ...cur,
        title,
        body,
        text: `【${title}】${body ? '\n\n' + body : ''}`,
        // 编辑时增删图片要同步附件清单，否则缩略图/领取附件会错。
        fileIds: patch.fileIds ?? cur.fileIds ?? [],
      };
      await this.kvSet('todo:open', open, groupId);
      return this.toEntry(open[idx], 'open');
    });
  }

  /** 删除：open 或 done 里按 id + 主题删除。 */
  async removeEntry(id: number, groupId?: number): Promise<boolean> {
    return withLock(this.lockOf(groupId), async () => {
      for (const bucket of ['todo:open', 'todo:done'] as const) {
        const list = await this.listRaw(bucket, groupId);
        const idx = list.findIndex((t) => Number(t.id) === id && String(t.topic || '') === '共享任务');
        if (idx < 0) continue;
        list.splice(idx, 1);
        await this.kvSet(bucket, list, groupId);
        return true;
      }
      return false;
    });
  }

  /** 领取回填：open → done。幂等：已 done 时只清 open，不重复追加。 */
  async markDone(id: number, note: string, groupId?: number): Promise<RtEntry | null> {
    return withLock(this.lockOf(groupId), async () => {
      const done = await this.listRaw('todo:done', groupId);
      const already = done.find((t) => Number(t.id) === id && String(t.topic || '') === '共享任务');
      const open = await this.listRaw('todo:open', groupId);
      const idx = open.findIndex((t) => Number(t.id) === id && String(t.topic || '') === '共享任务');
      if (idx < 0) {
        if (already) return this.toEntry(already, 'done');
        return null;
      }
      const task = open.splice(idx, 1)[0]!;
      const moved = already ?? { ...task, status: 'done', doneAt: rfcNow(), note: String(note || '') };
      // 先写 done 再删 open：最坏短暂重复（读时按 id 去重），不会两头都丢。
      if (!already) await this.kvSet('todo:done', [...done, moved], groupId);
      await this.kvSet('todo:open', open, groupId);
      return this.toEntry(moved, 'done');
    });
  }

  /** 看板拖回：done → open。幂等：open 里已有则只清 done。 */
  async reopenEntry(id: number, groupId?: number): Promise<RtEntry | null> {
    return withLock(this.lockOf(groupId), async () => {
      const open = await this.listRaw('todo:open', groupId);
      const alreadyOpen = open.find((t) => Number(t.id) === id && String(t.topic || '') === '共享任务');
      const done = await this.listRaw('todo:done', groupId);
      const idx = done.findIndex((t) => Number(t.id) === id && String(t.topic || '') === '共享任务');
      if (idx < 0) {
        if (alreadyOpen) return this.toEntry(alreadyOpen, 'open');
        return null;
      }
      const task = done.splice(idx, 1)[0]!;
      const moved = alreadyOpen ?? { ...task, status: 'open', doneAt: '', note: '' };
      if (!alreadyOpen) await this.kvSet('todo:open', [...open, moved], groupId);
      await this.kvSet('todo:done', done, groupId);
      return this.toEntry(moved, 'open');
    });
  }

  private toEntry(t: any, status: 'open' | 'done'): RtEntry {
    let body = t.body !== undefined && t.body !== null ? String(t.body) : String(t.text || '');
    // 旧数据常把标题嵌在正文开头（【标题】+空行+正文）：title 已有就去掉这段重复。
    const titleRaw = String(t.title || '');
    const prefix = titleRaw ? `【${titleRaw}】` : '';
    if (prefix && body.startsWith(prefix)) body = body.slice(prefix.length).replace(/^\s+/, '');
    // 图片清单：优先用 fileIds；旧客户端只在正文嵌 /files/<id> 时从正文兜底提取。
    const bodyIds = Array.from(body.matchAll(/\/files\/([\w.-]+)/g)).map((m) => m[1]!);
    const fileIds: string[] = Array.isArray(t.fileIds) && t.fileIds.length
      ? t.fileIds.map((f: any) => String(f))
      : Array.from(new Set(bodyIds));
    const altMap = new Map<string, string>();
    for (const m of body.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)) {
      const hit = /\/files\/([^)\s]+)/.exec(m[2] || '');
      if (hit && hit[1]) altMap.set(hit[1], (m[1] || '').trim());
    }
    const nameOf = (fid: string): string => altMap.get(fid) || `图片-${fid.slice(0, 6)}`;
    return {
      id: Number(t.id),
      groupId: 0,
      topic: String(t.topic || '共享任务'),
      // 旧数据没有 title/body：title 取 text 首行并剥掉 `【...】` 前缀，避免正文重复标题。
      title: String(t.title || stripBracketPrefix(String(t.text || '').split('\n')[0] || '')),
      text: body,
      status,
      createdBy: String(t.createdBy || ''),
      createdAt: String(t.createdAt || ''),
      doneAt: localTime(t.doneAt),
      doneNote: String(t.note || ''),
      images: fileIds.map((fid) => ({ id: fid, name: nameOf(fid), contentType: 'image/png', size: 0 })),
    };
  }

  // ─── 图床（条目配图）───────────────────────────────────────────────

  /** 上传图片（multipart，进当前用户的文件空间），返回 fileId。 */
  async uploadImage(input: {
    name: string;
    contentType: string;
    buffer: Buffer;
    groupId: number;
  }): Promise<{ fileId: string }> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(input.buffer)], { type: input.contentType }), input.name);
    form.append('accessLevel', 'public');
    if (input.groupId) form.append('groupId', String(input.groupId));
    const d = (await this.call<Record<string, unknown>>('/api/v1/files', { form } as RequestInit & { form: FormData })) as any;
    const fileId = String(d?.fileId || d?.id || '');
    if (!fileId) throw new RtRemoteError(0, '上传响应缺少 fileId');
    return { fileId };
  }

  /** 下载图片字节（prepare 时落到本地附件目录）。 */
  async downloadImage(fileId: string): Promise<Buffer> {
    const res = await fetch(`${this.settings.baseUrl}/files/${encodeURIComponent(fileId)}`, {
      headers: { authorization: `Bearer ${this.settings.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new RtRemoteError(res.status, `图片 ${fileId} 下载失败（HTTP ${res.status}）`);
    return Buffer.from(await res.arrayBuffer());
  }
}

function stripBracketPrefix(s: string): string {
  const m = /^【[^】]*】\s*(.*)$/.exec(s);
  return (m && m[1] ? m[1] : s).trim() || s.trim();
}

/** 完成时间统一按本地时区展示（历史上可能有 ISO/UTC 两种写法）。 */
function localTime(v: unknown): string {
  const s = String(v || '');
  if (!s) return '';
  if (!/[Zz]|[+-]\d{2}:?\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Dart toIso8601String 风格时间（沿用快照期 todo 数据口径，不要统一改掉）。 */
function dartNow(d = new Date()): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `.${pad(d.getMilliseconds(), 3)}000`
  );
}

function rfcNow(d = new Date()): string {
  return d.toISOString();
}

/** 图片落本地的暂存目录：按「组 / 条目」分，避免不同组的同号条目互相覆盖。 */
export function rtDownloadDir(groupId: number, entryId: number): string {
  const home = process.env.NX_KV_HOME || join(homedir(), '.nx-kv');
  return join(home, 'attachments', 'rt', `g${groupId || 0}`, String(entryId));
}
