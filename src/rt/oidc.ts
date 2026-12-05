// OIDC（授权码 + PKCE）对接外部 IdP——生产指向 go-ah / auth-hub。
//
// 这里只做「登录换身份」：拿到 userinfo 的 sub/preferred_username 就地签发
// 本服务自己的 session（后续请求全部走 session cookie / PAT，不再经过 IdP）。
// access_token / refresh_token 不落库——远程服务只需要「这个人是谁」。
import { createHash, randomBytes } from 'node:crypto';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  scopes: string;
  redirectUri: string;
}

export interface OidcDiscovery {
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
}

interface TokenResponse {
  id_token?: string;
  access_token?: string;
}

/** 发现文档：issuer 末尾拼 /.well-known/openid-configuration（RFC 8414 简化版）。 */
export async function discover(cfg: OidcConfig): Promise<OidcDiscovery> {
  const base = cfg.issuer.replace(/\/+$/, '');
  const url = `${base}/.well-known/openid-configuration`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`OIDC 发现失败 ${res.status}: GET ${url}`);
  const doc = (await res.json()) as Record<string, unknown>;
  for (const key of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint'] as const) {
    if (typeof doc[key] !== 'string') throw new Error(`OIDC 发现文档缺少 ${key}`);
  }
  return doc as unknown as OidcDiscovery;
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function newState(): string {
  return randomBytes(16).toString('hex');
}

export function authorizeUrl(cfg: OidcConfig, d: OidcDiscovery, state: string, challenge: string): string {
  const u = new URL(d.authorization_endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', cfg.redirectUri);
  u.searchParams.set('scope', cfg.scopes);
  u.searchParams.set('state', state);
  u.searchParams.set('nonce', randomBytes(12).toString('hex'));
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

/** code → token → userinfo。只取身份字段；userinfo 的 sub 优先，name / preferred_username 兜底。 */
export async function exchangeIdentity(
  cfg: OidcConfig,
  d: OidcDiscovery,
  code: string,
  verifier: string,
): Promise<{ sub: string; name: string }> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: cfg.redirectUri,
    client_id: cfg.clientId,
    code_verifier: verifier,
  });
  const res = await fetch(d.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OIDC 换 token 失败 ${res.status}: ${text.slice(0, 300)}`);
  }
  const tok = (await res.json()) as TokenResponse;
  const accessToken = tok.access_token || '';
  if (!accessToken) throw new Error('OIDC token 响应缺少 access_token');

  const ui = await fetch(d.userinfo_endpoint, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!ui.ok) throw new Error(`OIDC userinfo 失败 ${ui.status}`);
  const info = (await ui.json()) as Record<string, unknown>;
  const sub = String(info.sub ?? '');
  if (!sub) throw new Error('OIDC userinfo 缺少 sub');
  const name = String(info.preferred_username || info.name || info.email || sub);
  return { sub, name };
}

/**
 * 用 goah 的 access_token 直接换身份（插件「OIDC 统一登录」直通时用）：
 * 令牌是否有效由 IdP 的 userinfo 端点裁决，rt 不解析也不存令牌。
 * 无效 / 过期返回 null，由调用方按未登录处理。
 */
export async function introspectAccessToken(
  d: OidcDiscovery,
  token: string,
): Promise<{ sub: string; name: string } | null> {
  let res: Response;
  try {
    res = await fetch(d.userinfo_endpoint, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const info = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const sub = String(info.sub ?? '');
  if (!sub) return null;
  const name = String(info.preferred_username || info.name || info.email || sub);
  return { sub, name };
}
