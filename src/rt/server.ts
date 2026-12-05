// 远程服务 HTTP 层：Node 内置 http，零第三方依赖。
//
// 三类消费者：自见面板（cookie session）、nx-kv-rt 插件（Bearer PAT）、脚本 CLI。
// 认证形态只有两种：session cookie（OIDC / dev 登录后签发）与接入令牌（PAT）。
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, writeFileSync, statSync, unlinkSync } from 'node:fs';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { RtStore, sha256Hex } from './store.js';
import type { RtGroup, RtTokenCreated, RtWhoami } from '../shared/types.js';
import {
  authorizeUrl,
  discover,
  exchangeIdentity,
  introspectAccessToken,
  newState,
  pkcePair,
  type OidcConfig,
  type OidcDiscovery,
} from './oidc.js';

/** <home>/config.json 的形状（serve 参数优先于它）。 */
export interface RtFileConfig {
  port?: number;
  auth?: string;
  oidc?: { issuer?: string; clientId?: string; scopes?: string };
}

export interface RtServeOptions {
  port: number;
  home: string;
  authMode: 'oidc' | 'dev';
  oidc?: { issuer: string; clientId: string; scopes?: string };
  panelDir?: string;
}

interface RequestAuth {
  user: string;
  via: 'session' | 'token';
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 24 * 1024 * 1024; // 图片走 base64，给 24MB 上限

export function configPath(home: string): string {
  return join(home, 'config.json');
}

export function readConfigFile(home: string): RtFileConfig {
  const p = configPath(home);
  if (!existsSync(p)) return {};
  try {
    return (JSON.parse(readFileSync(p, 'utf8')) || {}) as RtFileConfig;
  } catch {
    return {};
  }
}

export function writeConfigFile(home: string, patch: Record<string, unknown>): void {
  const next = { ...readConfigFile(home), ...patch };
  writeFileSync(configPath(home), JSON.stringify(next, null, 2) + '\n', 'utf8');
}

function panelDirDefault(): string {
  // 编译产物 dist/rt/rt/server.js → dist/rt/panel；源码运行（tsx src/rt）→ assets/panel。
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, '..', 'panel'), join(here, '..', '..', 'assets', 'panel'), join(here, 'panel')];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.html'))) return dir;
  }
  return candidates[0]!;
}

export class RtServer {
  readonly store: RtStore;
  private readonly opts: RtServeOptions;
  private server: Server | null = null;
  private discovery: OidcDiscovery | null = null;
  /** goah access_token 的身份缓存（sha256(token) → 用户名 + 到期）；IdP 校验只发生在冷启动/过期时。 */
  private readonly idpCache = new Map<string, { user: string; exp: number }>();
  private readonly IDP_CACHE_TTL_MS = 60_000;

  constructor(opts: RtServeOptions) {
    this.opts = { ...opts, panelDir: opts.panelDir || panelDirDefault() };
    this.store = new RtStore(opts.home);
  }

  get oidcConfig(): OidcConfig | null {
    if (this.opts.authMode !== 'oidc' || !this.opts.oidc?.issuer || !this.opts.oidc?.clientId) return null;
    const issuer = this.opts.oidc.issuer.replace(/\/+$/, '');
    return {
      issuer,
      clientId: this.opts.oidc.clientId,
      scopes: this.opts.oidc.scopes || 'openid profile email',
      // redirect_uri 在发起登录时按请求 Host 现算（同一服务多入口访问都成立）。
      redirectUri: '',
    };
  }

  async start(): Promise<number> {
    const cfg = this.oidcConfig;
    if (cfg) {
      // 启动期预取发现文档：配置错误在起服务时就暴露，而不是第一次登录才炸。
      this.discovery = await discover({ ...cfg, redirectUri: 'http://localhost/auth/callback' });
    } else if (this.opts.oidc?.issuer) {
      // 非 OIDC 登录模式但给了 issuer：只为「认 goah access_token」预取发现文档。
      this.discovery = await discover({
        issuer: this.opts.oidc.issuer,
        clientId: this.opts.oidc.clientId || '',
        scopes: 'openid',
        redirectUri: 'http://localhost/auth/callback',
      });
    }
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e) => {
        this.json(res, 500, { error: 'internal', message: String((e as Error)?.message || e) });
      });
    });
    return new Promise((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.opts.port, () => resolve((this.server!.address() as any).port));
    });
  }

  close(): void {
    this.server?.close();
    this.store.close();
  }

  // ─── 基础工具 ──────────────────────────────────────────────────────

  private json(res: ServerResponse, status: number, data: unknown): void {
    const body = JSON.stringify(data);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(body);
  }

  private readBody(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          reject(new Error('请求体超过 24MB 上限'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  private async jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const raw = await this.readBody(req);
    if (!raw.length) return {};
    try {
      const parsed = JSON.parse(raw.toString('utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      throw new HttpError(400, '请求体不是合法 JSON');
    }
  }

  private async authOf(req: IncomingMessage): Promise<RequestAuth | null> {
    const bearer = String(req.headers.authorization || '');
    if (bearer.startsWith('Bearer ')) {
      const token = bearer.slice(7).trim();
      const user = this.store.userByToken(token);
      if (user) return { user, via: 'token' };
      // 非 PAT：按 goah access_token 处理（插件 OIDC 统一登录直通）。
      return await this.introspectBearer(token);
    }
    const cookie = String(req.headers.cookie || '');
    const hit = /(?:^|;\s*)rt_session=([\w]+)/.exec(cookie);
    if (hit) {
      const user = this.store.sessionUser(hit[1]!);
      if (user) return { user, via: 'session' };
    }
    return null;
  }

  /** goah access_token → 身份：命中短缓存直接回，否则打 IdP userinfo 校验。 */
  private async introspectBearer(token: string): Promise<RequestAuth | null> {
    if (!this.discovery) return null;
    const key = sha256Hex(token);
    const cached = this.idpCache.get(key);
    if (cached && cached.exp > Date.now()) return { user: cached.user, via: 'token' };
    const identity = await introspectAccessToken(this.discovery, token);
    if (!identity) {
      this.idpCache.delete(key);
      return null;
    }
    this.idpCache.set(key, { user: identity.name, exp: Date.now() + this.IDP_CACHE_TTL_MS });
    return { user: identity.name, via: 'token' };
  }

  private async requireAuth(req: IncomingMessage): Promise<RequestAuth> {
    const auth = await this.authOf(req);
    if (!auth) throw new HttpError(401, '未登录（先登录拿 session，或用接入令牌 Bearer）');
    return auth;
  }

  private setSessionCookie(res: ServerResponse, token: string): void {
    res.setHeader('set-cookie', `rt_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}`);
  }

  // ─── 路由 ──────────────────────────────────────────────────────────

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://local');
    const path = url.pathname;

    try {
      // ── OIDC 流程（不需要预登录）──
      if (path === '/auth/login') return await this.authLogin(req, res);
      if (path === '/auth/callback') return await this.authCallback(req, res);

      // ── 静态面板 ──
      if (req.method === 'GET' && (path === '/' || path === '/index.html')) return await this.serveStatic(res, 'index.html');
      if (req.method === 'GET' && path.startsWith('/panel/')) return await this.serveStatic(res, path.slice('/panel/'.length));

      // ── API ──
      if (path === '/api/dev/login' && req.method === 'POST') return await this.devLogin(req, res);
      if (path === '/api/whoami' && req.method === 'GET') return await this.whoami(req, res);
      if (path === '/api/logout' && req.method === 'POST') return await this.logout(req, res);
      if (path === '/api/groups' && req.method === 'GET') return await this.listGroups(req, res);
      if (path === '/api/groups' && req.method === 'POST') return await this.addGroup(req, res);
      {
        const gid = /^\/api\/groups\/(\d+)$/.exec(path);
        if (gid && req.method === 'PUT') return await this.renameGroup(res, Number(gid[1]), req);
        if (gid && req.method === 'DELETE') return await this.deleteGroup(res, Number(gid[1]), req);
      }
      {
        const eid = /^\/api\/entries\/(\d+)$/.exec(path);
        if (eid && req.method === 'GET') return await this.getEntry(req, res, Number(eid[1]));
        if (eid && req.method === 'PATCH') return await this.patchEntry(res, Number(eid[1]), req);
        if (eid && req.method === 'DELETE') return await this.deleteEntry(res, Number(eid[1]), req);
      }
      if (path === '/api/entries' && req.method === 'GET') return await this.listEntries(req, res, url);
      if (path === '/api/entries' && req.method === 'POST') return await this.addEntry(req, res);
      {
        const done = /^\/api\/entries\/(\d+)\/done$/.exec(path);
        if (done && req.method === 'POST') return await this.doneEntry(res, Number(done[1]), req);
      }
      if (path === '/api/images' && req.method === 'POST') return await this.uploadImage(req, res);
      {
        const img = /^\/images\/([\w-]+)$/.exec(path);
        if (img && req.method === 'GET') return await this.serveImage(req, res, img[1]!);
      }
      if (path === '/api/tokens' && req.method === 'GET') return await this.listTokens(req, res);
      if (path === '/api/tokens' && req.method === 'POST') return await this.createToken(req, res);
      {
        const tk = /^\/api\/tokens\/(\d+)$/.exec(path);
        if (tk && req.method === 'DELETE') return await this.deleteToken(req, res, Number(tk[1]));
      }

      this.json(res, 404, { error: 'not_found', message: `没有这个路由: ${req.method} ${path}` });
    } catch (e) {
      if (e instanceof HttpError) {
        this.json(res, e.status, { error: e.status === 401 ? 'unauthorized' : 'bad_request', message: e.message });
        return;
      }
      throw e;
    }
  }

  private serveStatic(res: ServerResponse, rel: string): void {
    const safe = rel.replace(/\\/g, '/').replace(/\.\./g, '');
    const file = join(this.opts.panelDir!, safe);
    if (!existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  }

  // ── 认证 ──

  private async authLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const cfg = this.oidcConfig;
    if (!cfg || !this.discovery) {
      throw new HttpError(400, '本服务未配置 OIDC（--auth oidc --oidc-issuer … --oidc-client-id …）；dev 模式请用面板的本地登录');
    }
    const redirectUri = `http://${req.headers.host || 'localhost'}/auth/callback`;
    const pair = pkcePair();
    const state = newState();
    this.store.saveOidcState(state, pair.verifier, '');
    const target = authorizeUrl({ ...cfg, redirectUri }, this.discovery, state, pair.challenge);
    res.writeHead(302, { location: target });
    res.end();
  }

  private async authCallback(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const cfg = this.oidcConfig;
    if (!cfg || !this.discovery) throw new HttpError(400, '本服务未配置 OIDC');
    const url = new URL(req.url || '/', 'http://local');
    const code = url.searchParams.get('code') || '';
    const state = url.searchParams.get('state') || '';
    const err = url.searchParams.get('error');
    if (err) throw new HttpError(400, `IdP 返回错误: ${err} ${url.searchParams.get('error_description') || ''}`);
    if (!code || !state) throw new HttpError(400, '回调缺少 code/state');
    const saved = this.store.takeOidcState(state);
    if (!saved) throw new HttpError(400, 'state 已失效（过期或重放），请重新登录');
    const redirectUri = `http://${req.headers.host || 'localhost'}/auth/callback`;
    const identity = await exchangeIdentity({ ...cfg, redirectUri }, this.discovery, code, saved.verifier);
    const session = this.store.createSession(identity.name);
    this.setSessionCookie(res, session.token);
    res.writeHead(302, { location: '/' });
    res.end();
  }

  private async devLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.opts.authMode !== 'dev') {
      throw new HttpError(403, '本服务是 OIDC 模式，dev 登录已关闭');
    }
    const body = await this.jsonBody(req);
    const name = String(body.name || '').trim() || 'dev-user';
    const session = this.store.createSession(name);
    this.setSessionCookie(res, session.token);
    this.json(res, 200, { user: name });
  }

  private async whoami(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = await this.authOf(req);
    const data: RtWhoami = {
      mode: this.opts.authMode,
      authed: !!auth,
      user: auth?.user || '',
      via: auth?.via || '',
    };
    this.json(res, 200, data);
  }

  private logout(req: IncomingMessage, res: ServerResponse): void {
    const cookie = String(req.headers.cookie || '');
    const hit = /(?:^|;\s*)rt_session=([\w]+)/.exec(cookie);
    if (hit) this.store.deleteSession(hit[1]!);
    res.setHeader('set-cookie', 'rt_session=; Path=/; HttpOnly; Max-Age=0');
    this.json(res, 200, { ok: true });
  }

  // ── groups / entries ──

  private async listGroups(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await this.requireAuth(req);
    const groups: RtGroup[] = this.store.listGroups();
    this.json(res, 200, { groups });
  }

  private async renameGroup(res: ServerResponse, id: number, req: IncomingMessage): Promise<void> {
    this.requireAuth(req);
    const body = await this.jsonBody(req);
    try {
      this.json(res, 200, { group: this.store.renameGroup(id, String(body.name || '')) });
    } catch (e) {
      throw new HttpError(400, String((e as Error)?.message || e));
    }
  }

  private async deleteGroup(res: ServerResponse, id: number, req: IncomingMessage): Promise<void> {
    this.requireAuth(req);
    if (!this.store.groupOf(id)) throw new HttpError(404, `group ${id} 不存在`);
    try {
      this.store.deleteGroup(id);
    } catch (e) {
      throw new HttpError(400, String((e as Error)?.message || e));
    }
    this.json(res, 200, { ok: true });
  }

  private async getEntry(req: IncomingMessage, res: ServerResponse, id: number): Promise<void> {
    this.requireAuth(req);
    const entry = this.store.entryOf(id);
    if (!entry) throw new HttpError(404, `条目 ${id} 不存在`);
    this.json(res, 200, { entry });
  }

  private async patchEntry(res: ServerResponse, id: number, req: IncomingMessage): Promise<void> {
    this.requireAuth(req);
    const body = await this.jsonBody(req);
    const patch: { title?: string; text?: string } = {};
    if (body.title !== undefined) patch.title = String(body.title);
    if (body.text !== undefined) patch.text = String(body.text);
    if (!Object.keys(patch).length) throw new HttpError(400, '没有要改的字段（title / text）');
    try {
      const entry = this.store.updateEntry(id, patch);
      if (!entry) throw new HttpError(404, `条目 ${id} 不存在`);
      this.json(res, 200, { entry });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, String((e as Error)?.message || e));
    }
  }

  private async deleteEntry(res: ServerResponse, id: number, req: IncomingMessage): Promise<void> {
    this.requireAuth(req);
    const entry = this.store.entryOf(id);
    if (!entry) throw new HttpError(404, `条目 ${id} 不存在`);
    this.store.deleteEntry(id);
    // 图片元数据行已随条目删除，落盘文件顺手清掉（读不到就跳过）。
    for (const img of entry.images) {
      const meta = this.store.imageMeta(img.id);
      if (!meta) continue;
      try {
        unlinkSync(this.store.imageFilePath(img.id, meta.ext));
      } catch {
        // 文件已不在：忽略
      }
    }
    this.json(res, 200, { ok: true, removedImages: entry.images.length });
  }

  private async addGroup(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = await this.requireAuth(req);
    const body = await this.jsonBody(req);
    const group = this.store.addGroup(String(body.name || ''));
    this.json(res, 200, { group, createdBy: auth.user });
  }

  private async listEntries(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    await this.requireAuth(req);
    const groupId = Number(url.searchParams.get('groupId') || 0);
    if (!groupId) throw new HttpError(400, '需要 groupId');
    const statusRaw = url.searchParams.get('status') || '';
    const status = statusRaw === 'open' || statusRaw === 'done' ? statusRaw : undefined;
    this.json(res, 200, { entries: this.store.listEntries(groupId, status) });
  }

  private async addEntry(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = await this.requireAuth(req);
    const body = await this.jsonBody(req);
    const groupId = Number(body.groupId || 0);
    const title = String(body.title || '').trim();
    if (!groupId) throw new HttpError(400, '需要 groupId');
    if (!this.store.groupOf(groupId)) throw new HttpError(404, `group ${groupId} 不存在`);
    if (!title) throw new HttpError(400, '标题不能为空');
    const entry = this.store.addEntry({
      groupId,
      title,
      text: String(body.text || ''),
      createdBy: auth.user,
    });
    const imageIds = Array.isArray(body.imageIds) ? body.imageIds.map((v) => String(v)) : [];
    for (const imageId of imageIds) {
      this.store.attachImage(imageId, entry.id);
    }
    this.json(res, 200, { entry: this.store.entryOf(entry.id) });
  }

  private async doneEntry(res: ServerResponse, id: number, req: IncomingMessage): Promise<void> {
    const auth = await this.requireAuth(req);
    const body = await this.jsonBody(req);
    const entry = this.store.markDone(id, String(body.note || `被 ${auth.user} 领取`));
    if (!entry) throw new HttpError(404, `条目 ${id} 不存在`);
    this.json(res, 200, { entry });
  }

  // ── images ──

  private async uploadImage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await this.requireAuth(req);
    const body = await this.jsonBody(req);
    const dataB64 = String(body.dataB64 || '');
    if (!dataB64) throw new HttpError(400, '需要 dataB64（图片 base64）');
    const raw = Buffer.from(dataB64.replace(/^data:[^,]*,/, ''), 'base64');
    if (!raw.length) throw new HttpError(400, 'dataB64 解不出内容');
    const name = String(body.name || 'image.png').replace(/[\\/\r\n]/g, '_');
    const contentType = String(body.contentType || 'image/png');
    const ext = extname(name) || '.png';
    const id = this.store.addImageMeta(0, name, contentType, raw.length, ext);
    writeFileSync(this.store.imageFilePath(id, ext), raw);
    this.json(res, 200, {
      image: { id, name, contentType, size: raw.length },
    });
  }

  private async serveImage(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    await this.requireAuth(req);
    const meta = this.store.imageMeta(id);
    if (!meta) throw new HttpError(404, `图片 ${id} 不存在`);
    const file = this.store.imageFilePath(id, meta.ext);
    if (!existsSync(file)) throw new HttpError(404, `图片 ${id} 的文件已丢失`);
    res.writeHead(200, { 'content-type': meta.contentType, 'cache-control': 'private, max-age=86400' });
    res.end(readFileSync(file));
  }

  // ── tokens ──

  private async listTokens(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = await this.requireAuth(req);
    if (auth.via !== 'session') throw new HttpError(403, '令牌管理只在面板里做（用 session 访问）');
    this.json(res, 200, { tokens: this.store.listTokens() });
  }

  private async createToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = await this.requireAuth(req);
    if (auth.via !== 'session') throw new HttpError(403, '令牌管理只在面板里做（用 session 访问）');
    const body = await this.jsonBody(req);
    const token = `rtp_${randomBytes(24).toString('hex')}`;
    const id = this.store.createToken(String(body.name || '接入令牌'), sha256Hex(token));
    const data: RtTokenCreated = { id, name: String(body.name || '接入令牌'), token };
    this.json(res, 200, data);
  }

  private async deleteToken(req: IncomingMessage, res: ServerResponse, id: number): Promise<void> {
    const auth = await this.requireAuth(req);
    if (auth.via !== 'session') throw new HttpError(403, '令牌管理只在面板里做（用 session 访问）');
    this.store.deleteToken(id);
    this.json(res, 200, { ok: true });
  }
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function startRtServer(opts: RtServeOptions): Promise<RtServer> {
  const server = new RtServer(opts);
  await server.start();
  return server;
}
