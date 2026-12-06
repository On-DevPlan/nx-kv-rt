// 新建页中间页（pretask 入口专用，不复用设置页看板）：
// 只列「待办」条目 + 顶部 filter 快速检索 + 组切换；领取成功后中间页终止（自动关闭）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { RtEntry, RtGroup } from '../shared/types.js';
import { importRemoteEntry } from './import-flow.js';
import { renderMd } from './md.js';

interface Status {
  baseUrl: string;
  hasToken: boolean;
  authed: boolean;
  user: string;
  groupId: number;
  groups?: RtGroup[];
  error?: string;
}

export default function RemotePicker({ api }: { api: PluginClientApi }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [entries, setEntries] = useState<RtEntry[]>([]);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(0);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const reqSeq = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setErr('');
    try {
      const s = (await api.rpc('status')) as Status;
      if (seq === reqSeq.current) setStatus(s);
      if (s.authed && s.groupId) {
        // 中间页只关心待办
        const data = (await api.rpc('listEntries', { groupId: s.groupId, status: 'open' })) as { entries: RtEntry[] };
        if (seq === reqSeq.current) setEntries(data.entries);
      } else if (seq === reqSeq.current) {
        setEntries([]);
      }
    } catch (e) {
      if (seq === reqSeq.current) setErr(String((e as Error)?.message || e));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filtered = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return entries;
    return entries.filter((e) => `${e.title}\n${e.text}\n${e.createdBy}`.toLowerCase().includes(k));
  }, [entries, q]);

  const targetTopic = String(api.ctx.topic?.name || api.ctx.dirKey || api.ctx.topicKey || '本地队列');
  // 没有 pretask 上下文（直接访问 /remote 链接）时不知道任务该落到哪个队列，禁止领取。
  const hasCtx = !!(api.ctx.dirKey || api.ctx.topicKey || api.ctx.groupId);

  async function switchGroup(groupId: number) {
    if (!status) return;
    const prev = status.groupId;
    setStatus({ ...status, groupId });
    setEntries([]);
    setErr('');
    try {
      await api.rpc('setGroup', { groupId });
      await refresh();
    } catch (e) {
      // 切组失败：回滚选中项，避免界面组与服务端 groupId 不一致。
      setStatus((s) => (s ? { ...s, groupId: prev } : s));
      setErr(String((e as Error)?.message || e));
    }
  }

  async function claim(entry: RtEntry) {
    if (!hasCtx) {
      setErr('当前页面没有任务落点上下文：请从「新建页 → 从远程任务列表创建」进入后再领取。');
      return;
    }
    setImporting(entry.id);
    setErr('');
    setMsg('');
    try {
      const r = await importRemoteEntry(api, entry.id);
      const imgNote = r.failures.length ? `；${r.failures.length} 张图片未挂上` : '';
      if (!r.markedDone) {
        // 本地已建、远程没回填：不能关页也不能静默，否则该条会被再次领取造成重复任务。
        setErr(`本地任务 #${r.taskId} 已创建，但远程回填失败（条目仍在待办）。请勿再次领取；可稍后手动重试或到远程面板标记完成。`);
        await refresh();
        return;
      }
      const done = `已领取到「${targetTopic}」本地任务 #${r.taskId}${imgNote}`;
      setMsg(done);
      api.toast?.(done); // 宿主级提示：页面关闭后仍可见
      // 中间页的终止：createDraft 通常已跳到新任务页；只有仍停在中间页时才主动关闭。
      window.setTimeout(() => {
        if (window.location.hash.includes('/plugin/nx-kv-rt/remote')) api.closePage?.();
      }, 800);
    } catch (e) {
      const m = String((e as Error)?.message || e);
      setErr(/没有 RPC 方法/.test(m) ? `${m}（请重启 nx-kv serve 加载新版插件）` : m);
    } finally {
      setImporting(0);
    }
  }

  function toggle(id: number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="rt-page rt-picker">
      <div className="rt-picker-bar">
        <select
          className="rt-select"
          value={status?.groupId || 0}
          onChange={(e) => void switchGroup(Number(e.target.value))}
          disabled={!status?.authed}
          title="工作空间"
        >
          {(status?.groups || []).map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>
        <input
          className="rt-input rt-picker-search"
          value={q}
          placeholder="过滤：标题 / 正文 / 创建人"
          autoFocus
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="rt-picker-count">{filtered.length} 条待办</span>
        <span style={{ flex: 1 }} />
        {!hasCtx ? <span className="rt-picker-count" title="直接从链接进入时没有任务落点">无落点上下文 · 不能领取</span> : null}
        <button className="rt-icon-btn" title="刷新" onClick={() => void refresh()}>↻</button>
        <button className="rt-btn rt-btn-ghost rt-btn-mini" title="关闭中间页" onClick={() => api.closePage?.()}>
          关闭
        </button>
      </div>

      <div className="rt-picker-hint">
        从远程任务列表创建：展开看详情 → 「领取到本机」；领取后中间页自动关闭，任务进入「{targetTopic}」。
      </div>

      {err ? <div className="rt-error">{err}</div> : null}
      {msg ? <div className="rt-toast">✓ {msg}</div> : null}

      {loading ? <div className="rt-muted" style={{ padding: 18 }}>加载中…</div> : null}
      {!loading && !status?.authed ? (
        <div className="rt-muted" style={{ padding: 18 }}>未登录（先到「远程任务」设置页登录）。</div>
      ) : null}
      {!loading && status?.authed && filtered.length === 0 ? (
        <div className="rt-picker-empty">{q.trim() ? `没有匹配「${q.trim()}」的待办` : '当前工作空间没有待办条目'}</div>
      ) : null}

      <div className="rt-picker-list">
        {filtered.map((e) => {
          const open = expanded.has(e.id);
          const hasDetail = !!e.text;
          return (
            <div className="rt-pick" key={e.id}>
              <button
                className="rt-pick-toggle"
                aria-expanded={open}
                disabled={!hasDetail}
                onClick={() => toggle(e.id)}
                title={open ? '收起' : '展开'}
              >
                <span className={`rt-caret${open ? ' is-open' : ''}`}>›</span>
              </button>
              <div className="rt-pick-main">
                <div className="rt-pick-title-row">
                  <span className="rt-pick-title">{e.title}</span>
                  {e.images.length ? <span className="rt-card2-imgcount">图 {e.images.length}</span> : null}
                  <span className="rt-card2-id">#{e.id}</span>
                </div>
                <div className="rt-card2-meta">
                  {String(e.createdBy || '—').split('@')[0]} · {e.createdAt.slice(5, 16).replace('T', ' ')}
                </div>
                {open && e.text ? (
                  <div
                    className="rt-pick-body"
                    dangerouslySetInnerHTML={{ __html: renderMd(e.text, status?.baseUrl || '') }}
                  />
                ) : null}
              </div>
              <button
                className="rt-btn rt-btn-primary rt-btn-small"
                disabled={importing !== 0 || !hasCtx}
                title={hasCtx ? undefined : '请从新建页 → 从远程任务列表创建进入'}
                onClick={() => void claim(e)}
              >
                {importing === e.id ? '领取中…' : '领取到本机'}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}