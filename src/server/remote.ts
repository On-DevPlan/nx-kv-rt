// 远程服务客户端：插件 server 半侧 → rt 服务的全部 HTTP 交互（含图片下载落盘）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PluginDb } from 'nx-kv/plugin-sdk';
import type { RtEntry, RtGroup, RtWhoami } from '../shared/types.js';
import { effectiveBaseUrl, readSettings, type RtSettings } from './store.js';

const TIMEOUT_MS = 20000;

export class RtRemoteError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export class RtClient {
  readonly settings: RtSettings;

  /** overrides 用于「保存前先拿候选配置试连」——不落库就能校验。 */
  constructor(db: PluginDb, overrides: Partial<RtSettings> = {}) {
    const base = readSettings(db);
    // 服务地址留空时用写死的默认地址（装上就能用，不必先填地址）。
    this.settings = { ...base, baseUrl: effectiveBaseUrl(base), ...overrides };
  }

  get configured(): boolean {
    return !!this.settings.token;
  }

  private async call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
    if (!this.settings.token) {
      throw new RtRemoteError(401, '还没登录（点「OIDC 统一登录」）');
    }
    const headers: Record<string, string> = { authorization: `Bearer ${this.settings.token}` };
    let body: string | undefined;
    if (init?.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.json);
    }
    const method = init?.method || (body !== undefined ? 'POST' : 'GET');
    let res: Response;
    try {
      res = await fetch(this.settings.baseUrl + path, { ...init, method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new RtRemoteError(0, `连不上远程服务 ${this.settings.baseUrl}: ${String((e as Error)?.message || e)}`);
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new RtRemoteError(res.status, String(data.message || `HTTP ${res.status}`));
    }
    return data as T;
  }

  whoami(): Promise<RtWhoami> {
    return this.call<RtWhoami>('/api/whoami');
  }

  groups(): Promise<RtGroup[]> {
    return this.call<{ groups: RtGroup[] }>('/api/groups').then((d) => d.groups);
  }

  entries(groupId: number, status?: 'open' | 'done'): Promise<RtEntry[]> {
    const q = new URLSearchParams({ groupId: String(groupId) });
    if (status) q.set('status', status);
    return this.call<{ entries: RtEntry[] }>(`/api/entries?${q}`).then((d) => d.entries);
  }

  createGroup(name: string): Promise<RtGroup> {
    return this.call<{ group: RtGroup }>('/api/groups', { json: { name } }).then((d) => d.group);
  }

  renameGroup(groupId: number, name: string): Promise<RtGroup> {
    return this.call<{ group: RtGroup }>(`/api/groups/${groupId}`, { method: 'PUT', json: { name } }).then((d) => d.group);
  }

  deleteGroup(groupId: number): Promise<void> {
    return this.call<{ ok: boolean }>(`/api/groups/${groupId}`, { method: 'DELETE' }).then(() => undefined);
  }

  saveEntry(input: { entryId?: number; groupId: number; title: string; text: string }): Promise<RtEntry> {
    if (input.entryId) {
      const patch: Record<string, string> = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.text !== undefined) patch.text = input.text;
      return this.call<{ entry: RtEntry }>(`/api/entries/${input.entryId}`, { method: 'PATCH', json: patch }).then((d) => d.entry);
    }
    return this.call<{ entry: RtEntry }>('/api/entries', {
      json: { groupId: input.groupId, title: input.title, text: input.text },
    }).then((d) => d.entry);
  }

  deleteEntry(entryId: number): Promise<void> {
    return this.call<{ ok: boolean }>(`/api/entries/${entryId}`, { method: 'DELETE' }).then(() => undefined);
  }

  uploadImage(input: { name: string; contentType: string; dataB64: string }): Promise<{ id: string; name: string }> {
    return this.call<{ image: { id: string; name: string } }>('/api/images', { json: input }).then((d) => d.image);
  }

  markDone(entryId: number, note: string): Promise<RtEntry> {
    return this.call<{ entry: RtEntry }>(`/api/entries/${entryId}/done`, { json: { note } }).then((d) => d.entry);
  }

  /** 下载一张远程图片到本地，返回落盘绝对路径。 */
  async downloadImage(entry: RtEntry, image: { id: string; name: string }, index: number): Promise<string> {
    const dir = rtDownloadDir(entry.id);
    mkdirSync(dir, { recursive: true });
    const res = await fetch(`${this.settings.baseUrl}/images/${encodeURIComponent(image.id)}`, {
      headers: { authorization: `Bearer ${this.settings.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new RtRemoteError(res.status, `图片 ${image.name} 下载失败（HTTP ${res.status}）`);
    const buf = Buffer.from(await res.arrayBuffer());
    const safe = image.name.replace(/[\\/:*?"<>|\r\n]/g, '_') || 'image.png';
    const path = join(dir, `${index + 1}-${safe}`);
    writeFileSync(path, buf);
    return path;
  }
}

/** 图片落本地的目录：nx-kv 附件仓旁边留一个 rt 子目录（localtask attach --path 从这里取）。 */
export function rtDownloadDir(entryId: number): string {
  const home = process.env.NX_KV_HOME || join(homedir(), '.nx-kv');
  return join(home, 'attachments', 'rt', String(entryId));
}
