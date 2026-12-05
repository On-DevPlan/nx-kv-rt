// nx-kv-rt 插件 server 半侧：pretask 面板入口 + 自有 RPC。
//
// 架构（2026-12-06 定稿）：不做任何本地/独立服务——远程就是 devctr 后端的 KV 模块
// （组 CRUD / KV 读写 / 图床全是现成接口）；鉴权 = 插件拉起 goah 统一登录，
// 授权码交给 devctr 换本系统 JWT，之后的 API 调用全部 Bearer 这个 JWT。
// 共享条目住在 KV 的 todo:open / todo:done（主题固定「共享任务」），与个人清单共存。
//
// 分工：图片下载/远程访问都在这里（node 进程）；任务创建与挂附件由 client 半侧走
// 宿主 API（createDraft → POST /api/localtasks/attach）——宿主契约要求附件操作
// 经过宿主附件仓，插件不直接写宿主的表。
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { definePlugin, paramsOf } from 'nx-kv/plugin-sdk';
import type { PluginContext, EntryView } from 'nx-kv/plugin-sdk';
import { migrateStorage, readSettings, writeSettings, effectiveBaseUrl, defaultBaseUrl, STORAGE_VERSION } from './store.js';
import { oidcConfigOf, exchangeByDevctr } from './remote.js';
import { rtDownloadDir, RtClient, RtRemoteError } from './remote.js';
import type { RtEntry } from '../shared/types.js';

interface PreparedEntry {
  entry: RtEntry;
  dir: string;
  images: Array<{ path: string; name: string }>;
  title: string;
  body: string;
}

function clearOn401(ctx: PluginContext, e: unknown): never {
  if (e instanceof RtRemoteError && e.status === 401) {
    writeSettings(ctx.storage, { token: '', user: '' });
    throw new RtRemoteError(401, '登录已失效，请重新登录');
  }
  throw e;
}

function requireToken(ctx: PluginContext): string {
  const s = readSettings(ctx.storage);
  if (!s.token) throw new RtRemoteError(401, '还没登录（点「OIDC 统一登录」）');
  return s.token;
}

export default definePlugin({
  id: 'nx-kv-rt',
  version: '0.4.0',
  api: '^1',
  name: '远程共享任务',
  description: '从远程共享任务列表（devctr KV）创建本地任务：远程图片自动下载并挂为附件，领取后远程条目标记 done。',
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
    /** 连接状态：设置页首屏 / 中间页的未登录提示都靠它。 */
    async status(ctx: PluginContext) {
      const settings = readSettings(ctx.storage);
      const base = {
        baseUrl: effectiveBaseUrl(settings),
        defaultBaseUrl: defaultBaseUrl(),
        baseUrlOverridden: !!settings.baseUrl,
        hasToken: !!settings.token,
        groupId: settings.groupId,
      };
      if (!settings.token) return { ...base, configured: false, authed: false, user: settings.user, groups: [] };
      try {
        requireToken(ctx);
        const client = new RtClient(ctx.storage);
        const [who, groups] = await Promise.all([client.whoami(), client.groups()]);
        // 登录者展示名随 status 回填（旧版本登录态可能没有这一列）。
        if (who.user && who.user !== settings.user) writeSettings(ctx.storage, { user: who.user });
        // 记住的组可能已被删除 / 失去权限 → 回落到第一个可用组，避免后续全部 permission denied。
        const validGroupId = groups.some((g) => g.id === settings.groupId) ? settings.groupId : groups[0]?.id || 0;
        if (validGroupId !== settings.groupId) writeSettings(ctx.storage, { groupId: validGroupId });
        return {
          ...base,
          groupId: validGroupId,
          configured: true,
          authed: who.authed,
          mode: who.mode,
          user: who.user,
          remoteTopic: '共享任务',
          groups,
        };
      } catch (e) {
        if (e instanceof RtRemoteError && e.status === 401) {
          writeSettings(ctx.storage, { token: '', user: '' });
          return { ...base, hasToken: false, configured: false, authed: false, user: '', groups: [] };
        }
        return { ...base, configured: true, authed: false, user: settings.user, groups: [], error: String((e as Error)?.message || e) };
      }
    },

    /** client 半侧生成 PKCE / state 后拿授权地址（issuer / client_id 由 devctr 下发）。 */
    async oidcAuthorizeUrl(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const redirectUri = String(params.redirectUri || '').trim();
      const state = String(params.state || '').trim();
      const challenge = String(params.challenge || '').trim();
      if (!redirectUri || !state || !challenge) throw new Error('缺少 redirectUri / state / challenge');
      const baseUrl = effectiveBaseUrl(readSettings(ctx.storage));
      const cfg = await oidcConfigOf(baseUrl);
      if (!cfg.enabled) throw new Error('devctr 未启用统一身份登录（OIDC disabled）');
      const u = new URL(cfg.authorizationEndpoint);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('client_id', cfg.clientId);
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('scope', (cfg.scopes || []).join(' ') || 'openid profile email');
      u.searchParams.set('state', state);
      u.searchParams.set('code_challenge', challenge);
      u.searchParams.set('code_challenge_method', 'S256');
      return { url: u.toString(), issuer: cfg.issuer, clientId: cfg.clientId, baseUrl };
    },

    /** 回跳收口：授权码 + verifier 交给 devctr 换本系统 JWT，存进插件设置。 */
    async oidcCallback(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const code = String(params.code || '').trim();
      const verifier = String(params.verifier || '').trim();
      const redirectUri = String(params.redirectUri || '').trim();
      if (!code || !verifier || !redirectUri) throw new Error('缺少 code / verifier / redirectUri');
      const baseUrl = effectiveBaseUrl(readSettings(ctx.storage));
      const identity = await exchangeByDevctr({ baseUrl, code, codeVerifier: verifier, redirectUri });
      writeSettings(ctx.storage, { token: identity.token, user: identity.user });
      return { ok: true, user: identity.user };
    },

    /** 退出：清本机登录态（goah 侧全局会话不动）。 */
    async logout(ctx: PluginContext) {
      writeSettings(ctx.storage, { token: '', user: '' });
      return { ok: true };
    },

    /** 改服务地址（默认写死 devctr；只有连别的实例时才用）。空串 = 回落默认地址。 */
    async setBaseUrl(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      let baseUrl = String(params.baseUrl || '').trim().replace(/\s+/g, '');
      if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
        if (/^[^/:]+(:\d+)?(\/|$)/.test(baseUrl)) baseUrl = `http://${baseUrl}`;
        else throw new Error('服务地址要以 http(s):// 开头（例：http://47.x.x.x:8988，或直接填 localhost:8988）');
      }
      // 换远程地址时清掉登录态：旧 JWT 不能跟着去新的服务端，必须重新登录。
      const next = writeSettings(ctx.storage, { baseUrl: baseUrl.replace(/\/+$/, ''), token: '', user: '' });
      return { ok: true, baseUrl: effectiveBaseUrl(next), relogin: true };
    },

    async setGroup(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const groupId = Number(params.groupId || 0);
      writeSettings(ctx.storage, { groupId });
      return { ok: true, groupId };
    },

    /** 远程条目列表（中间页 / 设置页共用）；缺省当前工作空间的未领取条目。 */
    async listEntries(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const settings = readSettings(ctx.storage);
      const groupId = Number(params.groupId || settings.groupId);
      requireToken(ctx);
      const status = params.status === 'done' ? 'done' : params.status === 'all' ? undefined : 'open';
      const client = new RtClient(ctx.storage);
      try {
        const entries = await client.entries(groupId, status as 'open' | 'done' | undefined);
        return { entries, groupId };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /** 工作空间 CRUD（devctr 组服务端原生支持）：新建 / 改名 / 删除。 */
    async createGroup(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const name = String(params.name || '').trim();
      if (!name) throw new Error('工作空间名不能为空');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const group = await client.createGroup(name);
        return { ok: true, group, groups: await client.groups() };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    async renameGroup(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const groupId = Number(params.groupId || 0);
      const name = String(params.name || '').trim();
      if (!groupId || !name) throw new Error('需要 groupId 与 name');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const group = await client.renameGroup(groupId, name);
        return { ok: true, group, groups: await client.groups() };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    async deleteGroup(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const groupId = Number(params.groupId || 0);
      if (!groupId) throw new Error('需要 groupId');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        await client.deleteGroup(groupId);
        const settings = readSettings(ctx.storage);
        if (settings.groupId === groupId) writeSettings(ctx.storage, { groupId: 0 });
        return { ok: true, groups: await client.groups() };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /** 条目 U/D：编辑（title + md 正文）与删除，走 KV 的 todo:open。 */
    async saveEntry(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0) || undefined;
      const title = String(params.title || '').trim();
      const text = String(params.text ?? '');
      if (!title) throw new Error('标题不能为空');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const settings = readSettings(ctx.storage);
        const entry = await client.saveEntry({
          entryId,
          groupId: Number(params.groupId || settings.groupId),
          title,
          text,
          createdBy: settings.user || 'shared',
        });
        return { ok: true, entry };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    async deleteEntry(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      if (!entryId) throw new Error('需要 entryId');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const ok = await client.deleteEntry(entryId, readSettings(ctx.storage).groupId);
        if (!ok) throw new RtRemoteError(404, `远程条目 #${entryId} 不存在`);
        return { ok: true };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /** 看板拖回：done → open。 */
    async reopenEntry(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      if (!entryId) throw new Error('需要 entryId');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const entry = await client.reopenEntry(entryId, readSettings(ctx.storage).groupId);
        if (!entry) throw new RtRemoteError(404, `远程条目 #${entryId} 不在已完成里`);
        return { ok: true, entry };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /** 领取完成后的暂存清理：删掉 prepare 落盘的图片目录（失败不影响主流程）。 */
    async cleanupPrepare(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      if (!entryId) return { ok: false };
      const dir = rtDownloadDir(readSettings(ctx.storage).groupId, entryId);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // 清理失败无所谓：只是暂存目录
      }
      return { ok: true };
    },

    /** md 编辑器贴图：base64 → devctr 图床，返回 /files/<fileId>（相对路径，配合 rtBase 用）。 */
    async uploadImage(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const name = String(params.name || 'image.png').replace(/[/\\:*?"<>|\r\n]/g, '_');
      const contentType = String(params.contentType || 'image/png');
      const dataB64 = String(params.dataB64 || '');
      if (!dataB64) throw new Error('缺少 dataB64');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const buffer = Buffer.from(dataB64.replace(/^data:[^,]*,/, ''), 'base64');
        const groupId = readSettings(ctx.storage).groupId;
        let fileId = '';
        try {
          ({ fileId } = await client.uploadImage({ name, contentType, buffer, groupId }));
        } catch (e) {
          // 组权限失效（组被删 / 被移出）时回落到个人空间再试一次。
          const denied =
            (e instanceof RtRemoteError && (e.status === 403 || e.status === 401)) ||
            /permission|denied|forbidden|无权限/i.test(String((e as Error)?.message || ''));
          if (!denied) throw e;
          ({ fileId } = await client.uploadImage({ name, contentType, buffer, groupId: 0 }));
        }
        return { ok: true, image: { id: fileId, name } };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /** 准备创建：图片全部下载到本地 + 拼任务正文；建任务由 client 走 createDraft。 */
    async prepare(ctx: PluginContext, raw: unknown): Promise<PreparedEntry> {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      if (!entryId) throw new Error('缺少 entryId');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      const settings = readSettings(ctx.storage);
      let entry: RtEntry | undefined;
      try {
        const entries = await client.entries(settings.groupId, 'open');
        entry = entries.find((e) => e.id === entryId);
      } catch (e) {
        clearOn401(ctx, e);
      }
      if (!entry) throw new RtRemoteError(404, `远程条目 #${entryId} 不存在或已被领取`);
      const images: Array<{ path: string; name: string }> = [];
      // 目录带组前缀：不同组的同号条目不能共用落盘目录。
      const dir = rtDownloadDir(settings.groupId, entry.id);
      mkdirSync(dir, { recursive: true });
      try {
        for (let i = 0; i < entry.images.length; i++) {
          const img = entry.images[i]!;
          let buf: Buffer;
          try {
            buf = await client.downloadImage(img.id);
          } catch (e) {
            clearOn401(ctx, e);
          }
          const safe = img.name.replace(/[\\/:*?"<>|\r\n]/g, '_') || `img-${i + 1}.png`;
          const path = join(dir, `${i + 1}-${safe}`);
          writeFileSync(path, buf);
          images.push({ path, name: img.name });
        }
      } catch (e) {
        // 下载中断不留半成品目录，避免下次用同名文件误判。
        try {
          const { rmSync } = await import('node:fs');
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // 清理失败不影响主错误
        }
        throw e;
      }
      return {
        entry,
        dir,
        images,
        title: entry.title,
        body: entry.text || entry.title,
      };
    },

    /** 本地任务落好之后回填远程：open → done，note 写明被哪个队列领走。 */
    async markDone(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      const note = String(params.note || '');
      if (!entryId) throw new Error('缺少 entryId');
      requireToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const entry = await client.markDone(entryId, note, readSettings(ctx.storage).groupId);
        if (!entry) throw new RtRemoteError(404, `远程条目 #${entryId} 不存在`);
        return { ok: true, entry };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },
  },
});
