// 新建页中间页：列出当前工作空间的远程未领取条目，选中即搬成本地任务。
import { useCallback, useEffect, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { RtEntry, RtGroup } from '../../shared/types.js';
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

export default function RemotePicker({ api }: { api: PluginClientApi }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [entries, setEntries] = useState<RtEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(0);
  const [busyMsg, setBusyMsg] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const s = (await api.rpc('status')) as Status;
      setStatus(s);
      if (s.configured && s.groupId) {
        const data = (await api.rpc('listEntries', {})) as { entries: RtEntry[] };
        setEntries(data.entries);
      } else {
        setEntries([]);
      }
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function switchGroup(groupId: number) {
    if (!status) return;
    setStatus({ ...status, groupId });
    await api.rpc('setGroup', { groupId });
    const data = (await api.rpc('listEntries', { groupId })) as { entries: RtEntry[] };
    setEntries(data.entries);
  }

  async function importOne(entryId: number) {
    setImporting(entryId);
    setErr('');
    setMsg('');
    try {
      const result = await importRemoteEntry(api, entryId, setBusyMsg);
      const imgNote = result.failures.length ? `；${result.failures.length} 张图片未挂上：${result.failures.join('；')}` : '';
      const remoteNote = result.markedDone ? '远程已标完成' : '远程标记失败（可在远程面板手动完成）';
      setMsg(`远程条目 #${entryId} → 本地任务 #${result.taskId}，${remoteNote}${imgNote}`);
      await refresh();
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setImporting(0);
      setBusyMsg('');
    }
  }

  if (loading && !status) return <div className="rt-page"><div className="rt-muted">读取远程连接状态…</div></div>;

  if (!status?.configured) {
    return (
      <div className="rt-page">
        <div className="rt-note">
          还没连接远程共享任务服务。先到「远程任务」设置页填服务地址与接入令牌。
        </div>
        <button className="rt-btn rt-btn-primary" onClick={() => api.navigate('#/plugin/nx-kv-rt/share')}>
          去连接远程服务
        </button>
      </div>
    );
  }

  if (status.error) {
    return (
      <div className="rt-page">
        <div className="rt-error">远程服务连接失败：{status.error}</div>
        <button className="rt-btn" onClick={() => void refresh()}>重试</button>
      </div>
    );
  }

  const groupOptions = status.groups || [];
  const currentGroup = groupOptions.find((g) => g.id === status.groupId);

  return (
    <div className="rt-page">
      <div className="rt-head">
        <div className="rt-head-main">
          <span className="rt-title">远程共享任务</span>
          <span className="rt-sub">
            {status.baseUrl} · 主题「共享任务」{status.user ? ` · ${status.user}` : ''}
          </span>
        </div>
        <div className="rt-head-actions">
          <select
            className="rt-select"
            value={status.groupId}
            onChange={(e) => void switchGroup(Number(e.target.value))}
          >
            {groupOptions.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </select>
          <button className="rt-btn" onClick={() => void refresh()}>刷新</button>
        </div>
      </div>

      {err ? <div className="rt-error">{err}</div> : null}
      {msg ? <div className="rt-ok">{msg}</div> : null}
      {busyMsg ? <div className="rt-muted">#{importing} 导入中 — {busyMsg}</div> : null}

      {currentGroup ? (
        <div className="rt-list">
          {entries.length === 0 && !loading ? (
            <div className="rt-muted">
              工作空间「{currentGroup.name}」暂无未领取的远程条目。在远程面板共享一条，或换个工作空间看看。
            </div>
          ) : null}
          {entries.map((e) => (
            <div className="rt-card" key={e.id}>
              <div className="rt-card-head">
                <span className="rt-card-title">{e.title}</span>
                <span className="rt-badge">#{e.id}</span>
                {e.images.length ? <span className="rt-badge rt-badge-img">🖼 {e.images.length}</span> : null}
              </div>
              <div className="rt-meta">
                {e.createdBy} · {e.createdAt.slice(0, 16).replace('T', ' ')}
              </div>
              {e.text ? <div className="rt-text">{e.text}</div> : null}
              <div className="rt-card-foot">
                <button
                  className="rt-btn rt-btn-primary"
                  disabled={importing !== 0}
                  onClick={() => void importOne(e.id)}
                >
                  {importing === e.id ? '导入中…' : '创建本地任务'}
                </button>
                <span className="rt-meta">图片 {e.images.length} 张随任务自动挂为附件；领取后远程标记 done</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rt-note">先选一个工作空间。</div>
      )}
    </div>
  );
}
