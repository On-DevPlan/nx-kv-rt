// nx-kv-rt 插件 server 半侧：pretask 面板入口 + 自有 RPC。
//
// 分工：图片下载/远程访问都在这里（node 进程）；任务创建与挂附件由 client 半侧走
// 宿主 API（createDraft → POST /api/localtasks/attach）——宿主契约要求附件操作
// 经过宿主附件仓，插件不直接写宿主的表。
import { definePlugin, paramsOf } from 'nx-kv/plugin-sdk';
import type { PluginContext, EntryView } from 'nx-kv/plugin-sdk';
import { migrateStorage, readSettings, writeSettings, STORAGE_VERSION } from './store.js';
import { rtDownloadDir, RtClient, RtRemoteError } from './remote.js';
import type { RtEntry } from '../shared/types.js';

interface PreparedEntry {
  entry: RtEntry;
  dir: string;
  images: Array<{ path: string; name: string }>;
  title: string;
  body: string;
}

export default definePlugin({
  id: 'nx-kv-rt',
  version: '0.1.0',
  api: '^1',
  name: '远程共享任务',
  description: '从远程共享任务列表（nx-kv-rt 服务）创建本地任务：远程图片自动下载并挂为附件，领取后远程条目标记 done。',
  icon: 'remote',
  order: 30,
  defaultEnabled: true,
  storageVersion: STORAGE_VERSION,
  migrateStorage,
  entries(): EntryView[] {
    return [
      {
        id: 'nx-kv-rt:remote',
        pluginId: 'nx-kv-rt',
        label: '从远程任务列表创建…',
        description: '从远程任务列表里挑一条，搬成本地队列任务（图片自动下载为附件）',
        icon: 'remote',
        kind: 'panel',
        order: 30,
        ui: { panel: 'remote' },
        panel: { title: '从远程任务创建' },
      },
    ];
  },
  // 面板入口自己落任务（createDraft），不走宿主草稿生成。
  async buildDraft() {
    throw new Error('远程共享任务入口通过面板创建任务，不走 pretask.draft');
  },
  rpc: {
    /** 连接状态：设置页首屏 / 中间页的未配置提示都靠它。 */
    async status(ctx: PluginContext) {
      const settings = readSettings(ctx.storage);
      const client = new RtClient(ctx.storage);
      const base = {
        baseUrl: settings.baseUrl,
        hasToken: !!settings.token,
        groupId: settings.groupId,
        configured: client.configured,
      };
      if (!client.configured) return { ...base, authed: false, mode: '', user: '', groups: [] };
      try {
        const [who, groups] = await Promise.all([client.whoami(), client.groups()]);
        return {
          ...base,
          authed: who.authed,
          mode: who.mode,
          user: who.user,
          via: who.via,
          remoteTopic: '共享任务',
          groups,
        };
      } catch (e) {
        return { ...base, authed: false, error: String((e as Error)?.message || e) };
      }
    },

    /** 保存连接（设置页）：拿候选配置先试连（whoami + groups），全绿才落库。 */
    async configure(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      let baseUrl = String(params.baseUrl || '').trim().replace(/\s+/g, '');
      if (!baseUrl) throw new Error('缺少服务地址');
      // 裸地址（host:port / localhost / IP）自动补 http://——本机与内网部署的常态写法。
      if (!/^https?:\/\//i.test(baseUrl)) {
        if (/^[^/:]+(:\d+)?(\/|$)/.test(baseUrl)) baseUrl = `http://${baseUrl}`;
        else throw new Error('服务地址要以 http(s):// 开头（例：http://47.x.x.x:8910，或直接填 localhost:8910）');
      }
      baseUrl = baseUrl.replace(/\/+$/, '');
      const token = String(params.token || '').trim();
      if (!token) throw new Error('缺少接入令牌（远程面板「接入令牌」页签发）');
      const candidate = new RtClient(ctx.storage, { baseUrl, token });
      const who = await candidate.whoami();
      if (!who.authed) throw new Error('令牌无效或已过期（远程面板重新签发一个）');
      const groups = await candidate.groups();
      writeSettings(ctx.storage, { baseUrl, token });
      const settings = readSettings(ctx.storage);
      // 记住的 group 已不存在（远端重建过）→ 回落到第一个，避免静默指空。
      const groupId = groups.some((g) => g.id === settings.groupId) ? settings.groupId : groups[0]?.id || 0;
      if (groupId !== settings.groupId) writeSettings(ctx.storage, { groupId });
      return { ok: true, user: who.user, mode: who.mode, groups, groupId };
    },

    async setGroup(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const groupId = Number(params.groupId || 0);
      writeSettings(ctx.storage, { groupId });
      return { ok: true, groupId };
    },

    /** 远程条目列表（中间页 / 设置页共用）；缺省当前 group 的未领取条目。 */
    async listEntries(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const settings = readSettings(ctx.storage);
      const groupId = Number(params.groupId || settings.groupId);
      if (!groupId) throw new RtRemoteError(0, '先选一个工作空间');
      const status = params.status === 'done' ? 'done' : params.status === 'all' ? undefined : 'open';
      const client = new RtClient(ctx.storage);
      const entries = await client.entries(groupId, status as 'open' | 'done' | undefined);
      return { entries, groupId };
    },

    /**
     * 准备创建：把远程条目的图片全部下载到本地，拼好任务正文。
     * 真正建任务仍由 client 调 createDraft——先落本地、再标远程完成的顺序在 client 收口。
     */
    async prepare(ctx: PluginContext, raw: unknown): Promise<PreparedEntry> {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      if (!entryId) throw new Error('缺少 entryId');
      const client = new RtClient(ctx.storage);
      const settings = readSettings(ctx.storage);
      const entries = await client.entries(settings.groupId, 'open');
      const entry = entries.find((e) => e.id === entryId);
      if (!entry) throw new RtRemoteError(404, `远程条目 #${entryId} 不存在或已被领取`);
      const images: Array<{ path: string; name: string }> = [];
      for (let i = 0; i < entry.images.length; i++) {
        const img = entry.images[i]!;
        const path = await client.downloadImage(entry, img, i);
        images.push({ path, name: img.name });
      }
      return {
        entry,
        dir: rtDownloadDir(entry.id),
        images,
        title: entry.title,
        body: entry.text || entry.title,
      };
    },

    /** 本地任务落好之后回填远程：done + note（被哪个队列领走了）。 */
    async markDone(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      const note = String(params.note || '');
      if (!entryId) throw new Error('缺少 entryId');
      const client = new RtClient(ctx.storage);
      const entry = await client.markDone(entryId, note);
      return { ok: true, entry };
    },
  },
});
