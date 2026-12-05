// 「远程任务」设置页：连接配置 + 登录态 + 查看共享任务 + 切换工作空间。
import { useCallback, useEffect, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { RtEntry, RtGroup } from '../shared/types.js';
import { importRemoteEntry } from './import-flow.js';

interface Status {
  baseUrl: string;
  hasToken: boolean;
  configured: boolean;
  authed: boolean;
  mode: string;
  user: string;
  groupId: number;
  groups?: RtGroup[];
  error?: string;
}

export default function SharePage({ api }: { api: PluginClientApi }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [token, setToken] = useState('');
  const [tab, setTab] = useState<'open' | 'done'>('open');
  const [entries, setEntries] = useState<RtEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(0);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // 「已连接」提示是瞬态：几秒后淡出，常驻状态只留卡内徽章，不做双重展示。
  useEffect(() => {
    if (!msg) return undefined;
    const t = setTimeout(() => setMsg(''), 4000);
    return () => clearTimeout(t);
  }, [msg]);

  const loadEntries = useCallback(async (groupId: number, which: 'open' | 'done') => {
    setEntries([]);
    try {
      const data = (await api.rpc('listEntries', { groupId, status: which })) as { entries: RtEntry[] };
      setEntries(data.entries);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  }, [api]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const s = (await api.rpc('status')) as Status;
      setStatus(s);
      setBaseUrl(s.baseUrl);
      if (s.configured && s.groupId) await loadEntries(s.groupId, tab);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setLoading(false);
    }
  }, [api, loadEntries, tab]);

  useEffect(() => {
    void refresh();
    // tab 变化重拉条目（连接状态不用重查）。
  }, [refresh]);

  async function switchTab(which: 'open' | 'done') {
    setTab(which);
    if (status?.groupId) await loadEntries(status.groupId, which);
  }

  async function connect() {
    setErr('');
    setMsg('');
    try {
      const result = (await api.rpc('configure', { baseUrl, token })) as {
        user: string;
        mode: string;
        groups: RtGroup[];
        groupId: number;
      };
      setMsg(`已连接：${result.user}（${result.mode === 'oidc' ? 'OIDC 统一登录' : 'dev 模式'}）`);
      setToken('');
      await refresh();
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  }

  async function switchGroup(groupId: number) {
    if (!status) return;
    setStatus({ ...status, groupId });
    await api.rpc('setGroup', { groupId });
    await loadEntries(groupId, tab);
  }

  async function importOne(entryId: number) {
    setImporting(entryId);
    setErr('');
    setMsg('');
    try {
      const result = await importRemoteEntry(api, entryId);
      const imgNote = result.failures.length ? `；${result.failures.length} 张图片未挂上：${result.failures.join('；')}` : '';
      setMsg(`远程条目 #${entryId} → 本地任务 #${result.taskId}${imgNote}`);
      if (status?.groupId) await loadEntries(status.groupId, tab);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setImporting(0);
    }
  }

  return (
    <div className="rt-page">
      {err ? <div className="rt-error">{err}</div> : null}
      {msg ? <div className="rt-ok">{msg}</div> : null}

      <div className="rt-card">
        <div className="rt-card-head">
          <span className="rt-card-title">连接远程服务</span>
          {status?.configured ? (
            <span className={`rt-badge ${status.authed ? 'rt-badge-open' : 'rt-badge-warn'}`}>
              {status.authed ? `已登录 · ${status.user}` : '未登录 / 令牌失效'}
            </span>
          ) : null}
        </div>
        <div className="rt-form">
          <label className="rt-field">
            <span>服务地址</span>
            <input
              className="rt-input"
              type="text"
              value={baseUrl}
              placeholder="http://47.x.x.x:8910"
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </label>
          <label className="rt-field">
            <span>接入令牌</span>
            <input
              className="rt-input"
              type="password"
              value={token}
              placeholder="粘贴远程面板签发的令牌（rtp_…）"
              onChange={(e) => setToken(e.target.value)}
            />
            <span className="rt-meta">
              {status?.hasToken ? '已保存令牌；换填新令牌再点「保存并验证」即可覆盖。' : '在远程面板「接入令牌」页签发，只显示一次。'}
            </span>
          </label>
          <div className="rt-row">
            <button className="rt-btn rt-btn-primary" disabled={!baseUrl || !token} onClick={() => void connect()}>
              保存并验证
            </button>
            <button
              className="rt-btn"
              disabled={!baseUrl}
              onClick={() => window.open(baseUrl, '_blank')}
              title="打开远程面板：OIDC 统一登录 / 共享条目 / 签发令牌"
            >
              打开远程面板
            </button>
          </div>
          <div className="rt-meta" style={{ marginTop: 10 }}>
            领取方的完整链路：这里连上远程 → 新建页「从远程任务列表创建…」挑条目 → 图片自动下载挂附件 → 远程条目转 done。
          </div>
        </div>
      </div>

      {status?.configured ? (
        <>
          <div className="rt-card">
            <div className="rt-card-head">
              <span className="rt-card-title">工作空间与共享任务</span>
              <div className="rt-head-actions">
                <select className="rt-select" value={status.groupId} onChange={(e) => void switchGroup(Number(e.target.value))}>
                  {(status.groups || []).map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
                <div className="rt-seg">
                  <button className={tab === 'open' ? 'active' : ''} onClick={() => void switchTab('open')}>未领取</button>
                  <button className={tab === 'done' ? 'active' : ''} onClick={() => void switchTab('done')}>已完成</button>
                </div>
                <button className="rt-btn" onClick={() => status.groupId && void loadEntries(status.groupId, tab)}>刷新</button>
              </div>
            </div>
            {loading ? <div className="rt-muted">加载中…</div> : null}
            {!loading && entries.length === 0 ? <div className="rt-muted">（空）</div> : null}
            {entries.map((e) => (
              <div className="rt-entry" key={e.id}>
                <div className="rt-card-head">
                  <span className="rt-card-title">{e.title}</span>
                  <span className="rt-badge">#{e.id}</span>
                  {e.status === 'done' ? <span className="rt-badge">已完成</span> : null}
                </div>
                <div className="rt-meta">
                  {e.createdBy} · {e.createdAt.slice(0, 16).replace('T', ' ')}
                  {e.images.length ? ` · 图片 ${e.images.length} 张` : ''}
                </div>
                {e.text ? <div className="rt-text">{e.text}</div> : null}
                {e.status === 'done' && e.doneNote ? <div className="rt-done-note">✓ {e.doneNote}</div> : null}
                {e.status === 'open' ? (
                  <div className="rt-row" style={{ marginTop: 8 }}>
                    <button className="rt-btn rt-btn-small" disabled={importing !== 0} onClick={() => void importOne(e.id)}>
                      {importing === e.id ? '导入中…' : '创建本地任务'}
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
