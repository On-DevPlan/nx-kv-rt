// nx-kv-rt 插件 server 半侧：pretask 面板入口 + 自有 RPC。
//
// 登录口径：插件自己当 OIDC RP（公共客户端 + PKCE），浏览器被拉去 goah 统一登录，
// 回跳后由这里用授权码换 goah access_token；之后的 API 调用直接带这个 token，
// rt 侧拿它去 goah userinfo 校验——全程没有「手工贴令牌」这一环。
// 服务地址 / issuer / client_id 都有写死的默认值（见 oidc.ts），装上就能点登录。
//
// 分工：图片下载/远程访问都在这里（node 进程）；任务创建与挂附件由 client 半侧走
// 宿主 API（createDraft → POST /api/localtasks/attach）——宿主契约要求附件操作
// 经过宿主附件仓，插件不直接写宿主的表。
import { definePlugin, paramsOf } from 'nx-kv/plugin-sdk';
import type { PluginContext, EntryView } from 'nx-kv/plugin-sdk';
import { migrateStorage, readSettings, writeSettings, effectiveBaseUrl, STORAGE_VERSION } from './store.js';
import {
  authorizeUrl,
  DEFAULT_BASE_URL,
  DEFAULT_CLIENT_ID,
  DEFAULT_ISSUER,
  exchangeCode,
  refreshGrant,
} from './oidc.js';
import { rtDownloadDir, RtClient, RtRemoteError } from './remote.js';
import type { RtEntry } from '../shared/types.js';

interface PreparedEntry {
  entry: RtEntry;
  dir: string;
  images: Array<{ path: string; name: string }>;
  title: string;
  body: string;
}

/** 到期前 60 秒就续期，避免请求打到一半正好过期。 */
const REFRESH_SKEW_MS = 60_000;

/** 调 rt 之前保证 token 可用：没登录 / 过期且续不了 → 清掉并按 401 抛（UI 回到登录按钮）。 */
async function ensureToken(ctx: PluginContext): Promise<void> {
  const s = readSettings(ctx.storage);
  if (!s.token) throw new RtRemoteError(401, '还没登录（点「OIDC 统一登录」）');
  if (!s.expiresAt || Date.now() < s.expiresAt - REFRESH_SKEW_MS) return;
  if (!s.refreshToken) {
    writeSettings(ctx.storage, { token: '', expiresAt: 0 });
    throw new RtRemoteError(401, '登录已过期，请重新登录');
  }
  try {
    const grant = await refreshGrant({ refreshToken: s.refreshToken });
    writeSettings(ctx.storage, {
      token: grant.accessToken,
      refreshToken: grant.refreshToken || s.refreshToken,
      expiresAt: grant.expiresAt,
    });
  } catch {
    writeSettings(ctx.storage, { token: '', refreshToken: '', expiresAt: 0 });
    throw new RtRemoteError(401, '登录已过期，请重新登录');
  }
}

/** rt 返回 401（token 被吊销 / IdP 侧失效）：清登录态，让 UI 重新显示登录按钮。 */
function clearOn401(ctx: PluginContext, e: unknown): never {
  if (e instanceof RtRemoteError && e.status === 401) {
    writeSettings(ctx.storage, { token: '', refreshToken: '', expiresAt: 0 });
    throw new RtRemoteError(401, '登录已失效，请重新登录');
  }
  throw e;
}

export default definePlugin({
  id: 'nx-kv-rt',
  version: '0.2.0',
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
    /** 连接状态：设置页首屏 / 中间页的未登录提示都靠它。 */
    async status(ctx: PluginContext) {
      const settings = readSettings(ctx.storage);
      const base = {
        baseUrl: effectiveBaseUrl(settings),
        defaultBaseUrl: DEFAULT_BASE_URL,
        baseUrlOverridden: !!settings.baseUrl,
        hasToken: !!settings.token,
        issuer: DEFAULT_ISSUER,
        clientId: DEFAULT_CLIENT_ID,
        groupId: settings.groupId,
      };
      if (!settings.token) return { ...base, configured: false, authed: false, user: '', groups: [] };
      try {
        await ensureToken(ctx);
        const client = new RtClient(ctx.storage);
        const [who, groups] = await Promise.all([client.whoami(), client.groups()]);
        return {
          ...base,
          configured: true,
          authed: who.authed,
          mode: who.mode,
          user: who.user,
          via: who.via,
          remoteTopic: '共享任务',
          groups,
        };
      } catch (e) {
        if (e instanceof RtRemoteError && e.status === 401) {
          writeSettings(ctx.storage, { token: '', refreshToken: '', expiresAt: 0 });
          return { ...base, hasToken: false, configured: false, authed: false, user: '', groups: [] };
        }
        return { ...base, configured: true, authed: false, user: '', groups: [], error: String((e as Error)?.message || e) };
      }
    },

    /** client 半侧生成 PKCE / state 后拿授权地址（issuer / client_id 在这里补齐）。 */
    async oidcAuthorizeUrl(_ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const redirectUri = String(params.redirectUri || '').trim();
      const state = String(params.state || '').trim();
      const challenge = String(params.challenge || '').trim();
      if (!redirectUri || !state || !challenge) throw new Error('缺少 redirectUri / state / challenge');
      return authorizeUrl({ redirectUri, state, challenge });
    },

    /** 回跳收口：授权码 + verifier 换 goah access_token，存进插件设置。 */
    async oidcCallback(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const code = String(params.code || '').trim();
      const verifier = String(params.verifier || '').trim();
      const redirectUri = String(params.redirectUri || '').trim();
      if (!code || !verifier || !redirectUri) throw new Error('缺少 code / verifier / redirectUri');
      const grant = await exchangeCode({ code, verifier, redirectUri });
      writeSettings(ctx.storage, {
        token: grant.accessToken,
        refreshToken: grant.refreshToken,
        expiresAt: grant.expiresAt,
      });
      return { ok: true, hasRefresh: !!grant.refreshToken };
    },

    /** 退出：清本机登录态（goah 侧全局会话不动）。 */
    async logout(ctx: PluginContext) {
      writeSettings(ctx.storage, { token: '', refreshToken: '', expiresAt: 0 });
      return { ok: true };
    },

    /** 改服务地址（默认写死；只有连别的实例时才用）。空串 = 回落默认地址。 */
    async setBaseUrl(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      let baseUrl = String(params.baseUrl || '').trim().replace(/\s+/g, '');
      if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
        if (/^[^/:]+(:\d+)?(\/|$)/.test(baseUrl)) baseUrl = `http://${baseUrl}`;
        else throw new Error('服务地址要以 http(s):// 开头（例：http://47.x.x.x:8910，或直接填 localhost:8910）');
      }
      const next = writeSettings(ctx.storage, { baseUrl: baseUrl.replace(/\/+$/, '') });
      return { ok: true, baseUrl: effectiveBaseUrl(next) };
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
      await ensureToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const entries = await client.entries(groupId, status as 'open' | 'done' | undefined);
        return { entries, groupId };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /**
     * 准备创建：把远程条目的图片全部下载到本地，拼好任务正文。
     * 真正建任务仍由 client 调 createDraft——先落本地、再标远程完成的顺序在 client 收口。
     */
    async prepare(ctx: PluginContext, raw: unknown): Promise<PreparedEntry> {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      if (!entryId) throw new Error('缺少 entryId');
      await ensureToken(ctx);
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

    /** 工作空间 CRUD：新建 / 改名 / 删除（组内有条目时 rt 会拒绝，错误原样透出）。 */
    async createGroup(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const name = String(params.name || '').trim();
      if (!name) throw new Error('工作空间名不能为空');
      await ensureToken(ctx);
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
      await ensureToken(ctx);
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
      await ensureToken(ctx);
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

    /** 条目 U：新建 / 编辑（title + md 正文）。done 条目不改状态。 */
    async saveEntry(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0) || undefined;
      const title = String(params.title || '').trim();
      const text = String(params.text ?? '');
      if (!title) throw new Error('标题不能为空');
      await ensureToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const entry = await client.saveEntry({
          entryId,
          groupId: Number(params.groupId || readSettings(ctx.storage).groupId),
          title,
          text,
        });
        return { ok: true, entry };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /** 条目 D：删除远程条目（连同它的图片记录）。 */
    async deleteEntry(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      if (!entryId) throw new Error('需要 entryId');
      await ensureToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        await client.deleteEntry(entryId);
        return { ok: true };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /** md 编辑器贴图：base64 → rt 附件仓，返回 /images/<id>（相对路径，配合 rtBase 用）。 */
    async uploadImage(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const name = String(params.name || 'image.png')
        .replace(/[\/:*?\"<>|\r\n]/g, '_');
      const contentType = String(params.contentType || 'image/png');
      const dataB64 = String(params.dataB64 || '');
      if (!dataB64) throw new Error('缺少 dataB64');
      await ensureToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const image = await client.uploadImage({ name, contentType, dataB64 });
        return { ok: true, image };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },

    /** 本地任务落好之后回填远程：done + note（被哪个队列领走了）。 */
    async markDone(ctx: PluginContext, raw: unknown) {
      const params = paramsOf(raw);
      const entryId = Number(params.entryId || 0);
      const note = String(params.note || '');
      if (!entryId) throw new Error('缺少 entryId');
      await ensureToken(ctx);
      const client = new RtClient(ctx.storage);
      try {
        const entry = await client.markDone(entryId, note);
        return { ok: true, entry };
      } catch (e) {
        clearOn401(ctx, e);
      }
    },
  },
});
