// 插件 client 的 OIDC 登录发起：浏览器侧 PKCE + state，回跳地址是宿主静态路由下的回调页。
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';

const PKCE_KEY = 'nxkvrt.pkce';

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 回跳地址：宿主按 /plugins/<id>/assets/<文件> 直发插件包里的静态资产。
 *  localhost 显式换成 127.0.0.1：避免个别浏览器对 localhost 的解析怪癖，也让
 *  goah 侧只需注册一条确定的回调地址。 */
export function callbackUri(): string {
  return `${window.location.origin.replace('localhost', '127.0.0.1')}/plugins/nx-kv-rt/assets/oauth-callback.html`;
}

/**
 * 点「OIDC 统一登录」：生成 verifier/challenge/state，交给 server 半侧拼授权地址，
 * 然后整页跳去 goah（登录 + 同意授权），goah 再回跳到回调页完成换 token。
 */
export async function startOidcLogin(api: PluginClientApi): Promise<void> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const redirectUri = callbackUri();
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, redirectUri }));
  const { url } = (await api.rpc('oidcAuthorizeUrl', { redirectUri, state, challenge })) as { url: string };
  window.location.assign(url);
}
