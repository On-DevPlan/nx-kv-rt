// 插件 server 半侧的 IdP 客户端：直接对接 go-ah（默认写死），拿到的是 goah access_token。
//
// 口径：插件自己当 OIDC RP（公共客户端 + PKCE S256），浏览器被拉去 goah 登录授权，
// 回跳后由这里换 token；之后的 API 调用直接带 goah access_token，rt 侧按 userinfo 校验。
// 默认值写死是为了「装上就能点登录」——测试用环境变量覆盖。
export const DEFAULT_BASE_URL = process.env.NX_RT_DEFAULT_BASE_URL || 'http://47.110.80.47:8910';
export const DEFAULT_ISSUER = process.env.NX_RT_OIDC_ISSUER || 'http://47.110.80.47:8082';
export const DEFAULT_CLIENT_ID = process.env.NX_RT_OIDC_CLIENT_ID || 'nx-kv-rt';
const SCOPES = 'openid profile email';

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
}

export interface TokenGrant {
  accessToken: string;
  refreshToken: string;
  /** 绝对到期时间（毫秒）；IdP 没给 expires_in 时留 0（视为不过期）。 */
  expiresAt: number;
}

const discoveryCache = new Map<string, Discovery>();

async function discoveryOf(issuer: string): Promise<Discovery> {
  const hit = discoveryCache.get(issuer);
  if (hit) return hit;
  const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`OIDC 发现失败 ${res.status}: GET ${url}`);
  const doc = (await res.json()) as Record<string, unknown>;
  for (const key of ['authorization_endpoint', 'token_endpoint'] as const) {
    if (typeof doc[key] !== 'string') throw new Error(`OIDC 发现文档缺少 ${key}`);
  }
  const d = doc as unknown as Discovery;
  discoveryCache.set(issuer, d);
  return d;
}

/** 浏览器要跳的授权地址：state / challenge / redirectUri 由 client 半侧生成后传进来。 */
export async function authorizeUrl(input: {
  issuer?: string;
  clientId?: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): Promise<{ url: string; issuer: string; clientId: string }> {
  const issuer = (input.issuer || DEFAULT_ISSUER).replace(/\/+$/, '');
  const clientId = input.clientId || DEFAULT_CLIENT_ID;
  const d = await discoveryOf(issuer);
  const u = new URL(d.authorization_endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', input.redirectUri);
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('state', input.state);
  u.searchParams.set('code_challenge', input.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return { url: u.toString(), issuer, clientId };
}

async function tokenGrant(
  endpoint: string,
  clientId: string,
  body: URLSearchParams,
): Promise<TokenGrant> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OIDC 换 token 失败 ${res.status}: ${text.slice(0, 300)}`);
  }
  const tok = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  const accessToken = String(tok.access_token || '');
  if (!accessToken) throw new Error('OIDC token 响应缺少 access_token');
  return {
    accessToken,
    refreshToken: String(tok.refresh_token || ''),
    expiresAt: tok.expires_in ? Date.now() + Number(tok.expires_in) * 1000 : 0,
  };
}

/** 授权码 + PKCE verifier 换 token。 */
export async function exchangeCode(input: {
  issuer?: string;
  clientId?: string;
  code: string;
  verifier: string;
  redirectUri: string;
}): Promise<TokenGrant> {
  const d = await discoveryOf((input.issuer || DEFAULT_ISSUER).replace(/\/+$/, ''));
  return tokenGrant(
    d.token_endpoint,
    input.clientId || DEFAULT_CLIENT_ID,
    new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.clientId || DEFAULT_CLIENT_ID,
      code_verifier: input.verifier,
    }),
  );
}

/** 续期：公共客户端用 refresh_token + client_id 换新 access_token。 */
export async function refreshGrant(input: {
  issuer?: string;
  clientId?: string;
  refreshToken: string;
}): Promise<TokenGrant> {
  const d = await discoveryOf((input.issuer || DEFAULT_ISSUER).replace(/\/+$/, ''));
  return tokenGrant(
    d.token_endpoint,
    input.clientId || DEFAULT_CLIENT_ID,
    new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: input.refreshToken,
      client_id: input.clientId || DEFAULT_CLIENT_ID,
    }),
  );
}
