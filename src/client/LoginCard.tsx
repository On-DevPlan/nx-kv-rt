// 登录卡片：未登录态唯一的主操作——拉起 goah 统一登录。设置页与中间页共用。
import { useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import { startOidcLogin } from './auth.js';

export default function LoginCard({
  api,
  baseUrl,
  onError,
}: {
  api: PluginClientApi;
  baseUrl: string;
  onError: (message: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  async function login() {
    setLoading(true);
    try {
      await startOidcLogin(api);
    } catch (e) {
      setLoading(false);
      onError(String((e as Error)?.message || e));
    }
  }
  return (
    <div className="rt-card rt-login">
      <div className="rt-card-head">
        <span className="rt-card-title">统一登录</span>
      </div>
      <div className="rt-meta" style={{ marginTop: 6 }}>
        点下面的按钮会跳到你的统一登录平台（goah）登录并授权；回来后就能查看共享任务、把远程任务搬成本机队列任务。
      </div>
      <div className="rt-row" style={{ marginTop: 12 }}>
        <button className="rt-btn rt-btn-primary" disabled={loading} onClick={() => void login()}>
          {loading ? '正在跳转登录平台…' : 'OIDC 统一登录'}
        </button>
        <span className="rt-meta">远程服务 {baseUrl}</span>
      </div>
    </div>
  );
}
