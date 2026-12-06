// 「远程任务」页：devctr 组 = 共享范围。看板（未领取/已完成）+ vditor 编辑器 + 图片预览。
// 语义：组内条目本来就是共享的，所以动作叫「新建任务」，不再强调"共享"。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { RtEntry, RtGroup } from '../shared/types.js';
import { importRemoteEntry } from './import-flow.js';
import EntryEditor from './EntryEditor.js';
import Board from './Board.js';
import Lightbox from './Lightbox.js';

interface Status {
  baseUrl: string;
  defaultBaseUrl: string;
  baseUrlOverridden: boolean;
  hasToken: boolean;
  configured: boolean;
  authed: boolean;
  mode: string;
  user: string;
  groupId: number;
  groups?: RtGroup[];
  error?: string;
}

interface EditorState {
  mode: 'create' | 'edit';
  entry?: RtEntry;
}

function displayName(user: string): string {
  if (!user) return '未登录';
  if (user.includes('@')) return user.split('@')[0] || user;
  return user;
}

export default function SharePage({ api }: { api: PluginClientApi }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [entries, setEntries] = useState<RtEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(0);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [lightbox, setLightbox] = useState<{ images: Array<{ src: string; alt: string }>; index: number } | null>(null);
  const [q, setQ] = useState('');
  const [groupMode, setGroupMode] = useState<'' | 'create' | 'rename' | 'menu'>('');
  const [groupInput, setGroupInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // 请求序号：快速切组时只接受最后一次响应，避免旧组数据覆盖新组。
  const reqSeq = useRef(0);
  const loadEntries = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const data = (await api.rpc('listEntries', { status: 'all' })) as { entries: RtEntry[] };
      if (seq === reqSeq.current) setEntries(data.entries);
    } catch (e) {
      if (seq === reqSeq.current) setErr(String((e as Error)?.message || e));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [api]);

  const refresh = useCallback(async () => {
    setErr('');
    try {
      const s = (await api.rpc('status')) as Status;
      if (s.authed && !s.groupId && s.groups && s.groups.length) {
        s.groupId = s.groups[0]!.id;
        await api.rpc('setGroup', { groupId: s.groupId });
      }
      setStatus(s);
      setBaseUrlInput(s.baseUrl);
      if (s.authed) await loadEntries();
      else setEntries([]);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  }, [api, loadEntries]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!msg) return undefined;
    const t = setTimeout(() => setMsg(''), 4000);
    return () => clearTimeout(t);
  }, [msg]);

  // 组菜单：点外部或 Esc 关闭。
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (groupMode !== 'menu') return undefined;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setGroupMode('');
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGroupMode('');
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [groupMode]);

  const uploadImage = useCallback(
    async (file: File): Promise<string> => {
      const dataB64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('读文件失败'));
        reader.readAsDataURL(file);
      });
      const r = (await api.rpc('uploadImage', {
        name: file.name,
        contentType: file.type || 'image/png',
        dataB64,
      })) as { image: { id: string } };
      return `${status?.baseUrl || ''}/files/${r.image.id}`;
    },
    [api, status?.baseUrl],
  );

  async function switchGroup(groupId: number) {
    if (!status) return;
    setStatus({ ...status, groupId });
    setEntries([]); // 先清空：切组窗口内不能残留上一组的卡片
    await api.rpc('setGroup', { groupId });
    await loadEntries();
  }

  async function logout() {
    await api.rpc('logout');
    setEntries([]);
    setMsg('已退出登录');
    await refresh();
  }

  async function saveGroup() {
    const name = groupInput.trim();
    if (!name) return;
    setErr('');
    try {
      if (groupMode === 'create') {
        const r = (await api.rpc('createGroup', { name })) as { group: RtGroup };
        await api.rpc('setGroup', { groupId: r.group.id });
        setEntries([]);
        setMsg(`已创建「${name}」`);
      } else if (groupMode === 'rename' && status?.groupId) {
        await api.rpc('renameGroup', { groupId: status.groupId, name });
        setMsg(`已改名为「${name}」`);
      }
      setGroupMode('');
      setGroupInput('');
      await refresh();
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  }

  async function deleteGroup() {
    if (!status?.groupId) return;
    const name = (status.groups || []).find((g) => g.id === status.groupId)?.name || '';
    if (!window.confirm(`删除工作空间「${name}」？（组内不能有条目）`)) return;
    setErr('');
    try {
      const r = (await api.rpc('deleteGroup', { groupId: status.groupId })) as { groups: RtGroup[] };
      const first = r.groups[0]?.id || 0;
      await api.rpc('setGroup', { groupId: first });
      setMsg('工作空间已删除');
      await refresh();
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  }

  async function saveEntry(draft: { title: string; text: string }) {
    setEditorBusy(true);
    setErr('');
    try {
      if (editor?.mode === 'edit' && editor.entry) {
        await api.rpc('saveEntry', { entryId: editor.entry.id, title: draft.title, text: draft.text });
        setMsg(`#${editor.entry.id} 已保存`);
      } else {
        const r = (await api.rpc('saveEntry', {
          groupId: status?.groupId || 0,
          title: draft.title,
          text: draft.text,
        })) as { entry: RtEntry };
        setMsg(`已创建 #${r.entry.id}`);
      }
      setEditor(null);
      await loadEntries();
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setEditorBusy(false);
    }
  }

  async function deleteEntry(entry: RtEntry) {
    if (!window.confirm(`删除「${entry.title}」？`)) return;
    setErr('');
    try {
      await api.rpc('deleteEntry', { entryId: entry.id });
      setMsg(`#${entry.id} 已删除`);
      await loadEntries();
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  }

  async function moveEntry(entry: RtEntry, to: 'open' | 'done') {
    setErr('');
    // 乐观更新：拖完立刻落到目标列，失败再整体回读。
    setEntries((list) => list.map((x) => (x.id === entry.id ? { ...x, status: to } : x)));
    try {
      if (to === 'done') await api.rpc('markDone', { entryId: entry.id, note: '' });
      else await api.rpc('reopenEntry', { entryId: entry.id });
      await loadEntries();
    } catch (e) {
      const msg = String((e as Error)?.message || e);
      // 旧 serve 未重启时 RPC 可能不存在：给出可执行提示。
      setErr(/没有 RPC 方法/.test(msg) ? `${msg}（请重启 nx-kv serve 加载新版插件）` : msg);
      await loadEntries();
    }
  }

  async function importOne(entry: RtEntry) {
    setImporting(entry.id);
    setErr('');
    setMsg('');
    try {
      const result = await importRemoteEntry(api, entry.id);
      const imgNote = result.failures.length ? `；${result.failures.length} 张图片未挂上` : '';
      setMsg(`#${entry.id} → 本地任务 #${result.taskId}${imgNote}`);
      await loadEntries();
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setImporting(0);
    }
  }

  async function saveBaseUrl() {
    setErr('');
    try {
      const r = (await api.rpc('setBaseUrl', { baseUrl: baseUrlInput })) as { baseUrl: string };
      setMsg(`服务地址已设为 ${r.baseUrl}`);
      await refresh();
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  }

  const currentGroup = (status?.groups || []).find((g) => g.id === status?.groupId);
  const name = displayName(status?.user || '');
  // 只有「新建页 → 从远程任务列表创建」的入口才知道任务落到哪个 topic；
  // 设置页只做管理，不显示领取按钮。
  const canClaim =
    api.entry?.id === 'nx-kv-rt:remote' ||
    (typeof window !== 'undefined' && window.location.hash.includes('/plugin/nx-kv-rt/remote'));
  const keyword = q.trim().toLowerCase();
  const filtered = keyword
    ? entries.filter((e) => `${e.title}
${e.text}
${e.createdBy}`.toLowerCase().includes(keyword))
    : entries;

  return (
    <div className="rt-page rt-shell">
      {!status?.authed ? (
        <div className="rt-login">
          {err ? <div className="rt-error rt-error-floating">{err}</div> : null}
          <div className="rt-login-card">
            <div className="rt-login-title">远程任务</div>
            <p className="rt-login-sub">
              登录 devctr（统一身份）后，按工作空间查看与维护共享任务。服务地址 {status?.baseUrl || '—'}
              {status?.error ? ` · ${status.error}` : ''}
            </p>
            <div className="rt-row">
              <button
                className="rt-btn rt-btn-primary"
                disabled={loginBusy}
                onClick={() => {
                  setLoginBusy(true);
                  setErr('');
                  // 登录跳转在 auth.ts；这里动态引入避免循环依赖。
                  import('./auth.js')
                    .then((m) => m.startOidcLogin(api))
                    .catch((e) => {
                      setErr(String((e as Error)?.message || e));
                      setLoginBusy(false);
                    });
                }}
              >
                {loginBusy ? '正在跳转…' : '统一登录'}
              </button>
              <button className="rt-btn rt-btn-ghost" onClick={() => setShowAdvanced((v) => !v)}>
                {showAdvanced ? '收起' : '服务地址'}
              </button>
            </div>
            {showAdvanced ? (
              <div className="rt-row" style={{ marginTop: 8 }}>
                <input
                  className="rt-input"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder="http://47.110.80.47:8988"
                />
                <button className="rt-btn rt-btn-mini" onClick={() => void saveBaseUrl()}>保存</button>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <div className="rt-head2">
            <div className="rt-user" title={status.user}>
              <span className="rt-avatar">{name.slice(0, 1).toUpperCase()}</span>
              <span className="rt-user-name">{name}</span>
            </div>
            <span className="rt-vline" />
            <div className="rt-group-wrap">
            <button
              ref={triggerRef}
              className="rt-group-trigger"
              title={`当前工作空间：${currentGroup?.name || '—'}（点击切换 / 管理）`}
              onClick={() => setGroupMode(groupMode === 'menu' ? '' : 'menu')}
            >
              <span className="rt-group-badge">{(currentGroup?.name || '—').slice(0, 1)}</span>
              <span className="rt-group-name">{currentGroup?.name || '选择工作空间'}</span>
              {currentGroup?.members && currentGroup.members > 1 ? (
                <span className="rt-share-chip">共享 {currentGroup.members} 人</span>
              ) : null}
              <span className="rt-chevron">⌄</span>
            </button>
            {groupMode === 'menu' ? (
              <div className="rt-pop" ref={menuRef}>
                <div className="rt-pop-list">
                {(status.groups || []).map((g) => (
                  <button
                    key={g.id}
                    className={`rt-pop-item${g.id === status.groupId ? ' is-current' : ''}`}
                    onClick={() => { setGroupMode(''); if (g.id !== status.groupId) void switchGroup(g.id); }}
                  >
                    {g.id === status.groupId ? '✓ ' : ''}{g.name}
                    {g.members && g.members > 1 ? <span className="rt-pop-meta">共享 · {g.members} 人</span> : null}
                  </button>
                ))}
                </div>
                <div className="rt-pop-sep" />
                <button className="rt-pop-item" onClick={() => { setGroupMode('create'); setGroupInput(''); }}>新建工作空间</button>
                <button className="rt-pop-item" onClick={() => { setGroupMode('rename'); setGroupInput(currentGroup?.name || ''); }}>重命名当前工作空间</button>
                <button className="rt-pop-item rt-pop-danger" onClick={() => void deleteGroup()}>删除当前工作空间</button>
              </div>
            ) : null}
            </div>
            <span style={{ flex: 1 }} />
            <input
              className="rt-input rt-search"
              value={q}
              placeholder="搜索标题/正文"
              onChange={(e) => setQ(e.target.value)}
            />
            <button className="rt-btn rt-btn-primary" onClick={() => setEditor({ mode: 'create' })} disabled={!status.groupId}>
              新建任务
            </button>
            <button
              className="rt-icon-btn"
              title="刷新"
              onClick={() => {
                void loadEntries().then(() => setMsg('已刷新'));
              }}
            >
              ↻
            </button>
            <button className="rt-btn rt-btn-ghost rt-btn-mini" title="退出登录" onClick={() => void logout()}>退出</button>
          </div>



          {groupMode === 'create' || groupMode === 'rename' ? (
            <div className="rt-inline-form">
              <input
                className="rt-input"
                value={groupInput}
                autoFocus
                placeholder={groupMode === 'create' ? '新工作空间名' : '改名为'}
                onChange={(e) => setGroupInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void saveGroup();
                  if (e.key === 'Escape') setGroupMode('');
                }}
              />
              <button className="rt-btn rt-btn-primary rt-btn-mini" onClick={() => void saveGroup()}>确定</button>
              <button className="rt-btn rt-btn-ghost rt-btn-mini" onClick={() => setGroupMode('')}>取消</button>
            </div>
          ) : null}

          {canClaim ? (
            <div className="rt-mode-bar">
              从远程任务列表创建：展开挑一条 → 「领取到本机」会把它搬进当前本地队列并挂上图片附件。
            </div>
          ) : null}
          {err ? <div className="rt-error">{err}</div> : null}
          {msg ? <div className="rt-toast">✓ {msg}</div> : null}

          <div className="rt-board-wrap">
            {!status.groupId && (status.groups || []).length === 0 ? (
              <div className="rt-onboarding">
                <div className="rt-onboarding-title">还没有工作空间</div>
                <p className="rt-onboarding-sub">工作空间就是 devctr 的组：同组的人共享同一份任务清单。</p>
                <button
                  className="rt-btn rt-btn-primary"
                  onClick={() => { setGroupMode('create'); setGroupInput(''); }}
                >
                  新建工作空间
                </button>
              </div>
            ) : loading && entries.length === 0 ? (
              <div className="rt-skeleton">
                <div className="rt-skeleton-line" style={{ width: '32%' }} />
                <div className="rt-skeleton-line" style={{ width: '64%' }} />
                <div className="rt-skeleton-line" style={{ width: '48%' }} />
              </div>
            ) : (
              <>
                {keyword && filtered.length === 0 ? (
                  <div className="rt-noresult">没有匹配「{q.trim()}」的条目</div>
                ) : null}
                <Board
                  entries={filtered}
                rtBase={status.baseUrl}
                importing={importing}
                onPreview={(images, index) => setLightbox({ images, index })}
                onEdit={(e) => setEditor({ mode: 'edit', entry: e })}
                onDelete={(e) => void deleteEntry(e)}
                onImport={(e) => void importOne(e)}
                onReopen={(e) => void moveEntry(e, 'open')}
                onMove={(e, to) => void moveEntry(e, to)}
                  onCreate={() => setEditor({ mode: 'create' })}
                canClaim={canClaim}
                />
              </>
            )}
          </div>
        </>
      )}

      {lightbox ? (
        <Lightbox
          images={lightbox.images}
          index={lightbox.index}
          onIndex={(i) => setLightbox({ ...lightbox, index: i })}
          onClose={() => setLightbox(null)}
        />
      ) : null}

      {editor ? (
        <EntryEditor
          mode={editor.mode}
          initialTitle={editor.entry?.title || ''}
          initialText={editor.entry?.text || ''}
          rtBase={status?.baseUrl || ''}
          busy={editorBusy}
          onSave={(draft) => void saveEntry(draft)}
          onCancel={() => setEditor(null)}
          uploadImage={uploadImage}
        />
      ) : null}
    </div>
  );
}
