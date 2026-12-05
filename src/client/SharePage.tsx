// 「远程任务」设置页（高密度）：一行头部（登录态 · 工作空间 · 操作）+ 条目流。
// 登录态/工作空间/共享任务不再各占一张卡，全部收进同一行的头部。
import { useCallback, useEffect, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { RtEntry, RtGroup } from '../shared/types.js';
import { importRemoteEntry } from './import-flow.js';
import { startOidcLogin } from './auth.js';
import EntryEditor from './EntryEditor.js';
import { renderMd } from './md.js';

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

export default function SharePage({ api }: { api: PluginClientApi }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [tab, setTab] = useState<'open' | 'done'>('open');
  const [entries, setEntries] = useState<RtEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(0);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [groupInput, setGroupInput] = useState('');
  const [groupMode, setGroupMode] = useState<'' | 'create' | 'rename'>('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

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
      setBaseUrlInput(s.baseUrl);
      if (s.authed && s.groupId) await loadEntries(s.groupId, tab);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setLoading(false);
    }
  }, [api, loadEntries, tab]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!msg) return undefined;
    const t = setTimeout(() => setMsg(''), 4000);
    return () => clearTimeout(t);
  }, [msg]);

  const uploadImage = useCallback(async (file: File): Promise<string> => {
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
    return `${status?.baseUrl || ''}/images/${r.image.id}`;
  }, [api, status?.baseUrl]);

  async function switchTab(which: 'open' | 'done') {
    setTab(which);
    if (status?.groupId) await loadEntries(status.groupId, which);
  }

  async function switchGroup(groupId: number) {
    if (!status) return;
    setStatus({ ...status, groupId });
    await api.rpc('setGroup', { groupId });
    await loadEntries(groupId, tab);
  }

  async function logout() {
    await api.rpc('logout');
    setEntries([]);
    setMsg('已退出登录');
    await refresh();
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

  async function saveGroup() {
    const name = groupInput.trim();
    if (!name) return;
    setErr('');
    try {
      if (groupMode === 'create') {
        const r = (await api.rpc('createGroup', { name })) as { group: RtGroup };
        await api.rpc('setGroup', { groupId: r.group.id });
        const s = (await api.rpc('status')) as Status;
        setStatus(s);
        setMsg(`已创建「${name}」`);
      } else if (groupMode === 'rename' && status?.groupId) {
        const r = (await api.rpc('renameGroup', { groupId: status.groupId, name })) as { groups: RtGroup[] };
        setStatus((s) => (s ? { ...s, groups: r.groups } : s));
        setMsg(`已改名「${name}」`);
      }
      setGroupInput('');
      setGroupMode('');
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
      setStatus((s) => (s ? { ...s, groups: r.groups, groupId: first } : s));
      await api.rpc('setGroup', { groupId: first });
      setMsg('工作空间已删除');
      if (first) await loadEntries(first, tab);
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
        setMsg(`#${editor.entry.id} 已更新`);
      } else {
        const r = (await api.rpc('saveEntry', {
          groupId: status?.groupId || 0,
          title: draft.title,
          text: draft.text,
        })) as { entry: RtEntry };
        setMsg(`已共享 #${r.entry.id}`);
      }
      setEditor(null);
      if (status?.groupId) await loadEntries(status.groupId, tab);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setEditorBusy(false);
    }
  }

  async function deleteEntry(entryId: number) {
    if (!window.confirm(`删除远程条目 #${entryId}？`)) return;
    setErr('');
    try {
      await api.rpc('deleteEntry', { entryId });
      setMsg(`#${entryId} 已删除`);
      if (status?.groupId) await loadEntries(status.groupId, tab);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  }

  async function importOne(entryId: number) {
    setImporting(entryId);
    setErr('');
    setMsg('');
    try {
      const result = await importRemoteEntry(api, entryId);
      const imgNote = result.failures.length ? `；${result.failures.length} 张图片未挂上：${result.failures.join('；')}` : '';
      setMsg(`#${entryId} → 本地任务 #${result.taskId}${imgNote}`);
      if (status?.groupId) await loadEntries(status.groupId, tab);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setImporting(0);
    }
  }

  const currentGroup = (status?.groups || []).find((g) => g.id === status?.groupId);

  return (
    <div className="rt-page">
      {err ? <div className="rt-error">{err}</div> : null}
      {msg ? <div className="rt-ok rt-flash">{msg}</div> : null}

      {!status?.authed ? (
        <div className="rt-card">
          <div className="rt-row">
            <button
              className="rt-btn rt-btn-primary rt-btn-small"
              disabled={loginBusy}
              onClick={() => {
                setLoginBusy(true);
                setErr('');
                startOidcLogin(api)
                  .catch((e) => {
                    setErr(String((e as Error)?.message || e));
                    setLoginBusy(false);
                  });
              }}
            >
              {loginBusy ? '正在跳转登录平台…' : 'OIDC 统一登录'}
            </button>
            <span className="rt-meta">
              跳转统一登录平台（goah）授权后即可使用；远程服务 {status?.baseUrl || '—'}
              {status?.error ? ` · ${status.error}` : ''}
            </span>
          </div>
          {showAdvanced || status?.baseUrlOverridden ? (
            <div className="rt-row" style={{ marginTop: 6 }}>
              <input
                className="rt-input"
                style={{ width: 220 }}
                type="text"
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
              />
              <button className="rt-btn rt-btn-small" onClick={() => void saveBaseUrl()}>保存地址</button>
            </div>
          ) : null}
          <button className="rt-btn rt-btn-small" style={{ marginTop: 6 }} onClick={() => setShowAdvanced((v) => !v)}>
            {showAdvanced ? '收起' : '改服务地址'}
          </button>
        </div>
      ) : (
        <>
          <div className="rt-card">
            <div className="rt-row rt-head-line">
              <span className="rt-badge rt-badge-open" title={`统一登录 ${status.mode === 'oidc' ? 'OIDC' : status.mode || ''}`}>
                {status.user}
              </span>
              <button className="rt-btn rt-btn-mini" onClick={() => void logout()}>退出</button>
              <span className="rt-sep" />
              <select className="rt-select" value={status.groupId} onChange={(e) => void switchGroup(Number(e.target.value))} title="切换工作空间">
                {(status.groups || []).map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
              {groupMode === '' ? (
                <>
                  <button className="rt-btn rt-btn-mini" title="新建工作空间" onClick={() => { setGroupMode('create'); setGroupInput(''); }}>＋</button>
                  {currentGroup ? (
                    <>
                      <button className="rt-btn rt-btn-mini" title={`重命名「${currentGroup.name}」`} onClick={() => { setGroupMode('rename'); setGroupInput(currentGroup.name); }}>✎</button>
                      <button className="rt-btn rt-btn-mini" title="删除工作空间（须为空）" onClick={() => void deleteGroup()}>✕</button>
                    </>
                  ) : null}
                </>
              ) : null}
              <span style={{ flex: 1 }} />
              {tab === 'open' ? (
                <button className="rt-btn rt-btn-primary rt-btn-small" onClick={() => setEditor({ mode: 'create' })} disabled={!status.groupId}>
                  共享一条任务
                </button>
              ) : null}
              <div className="rt-seg">
                <button className={tab === 'open' ? 'active' : ''} onClick={() => void switchTab('open')}>未领取</button>
                <button className={tab === 'done' ? 'active' : ''} onClick={() => void switchTab('done')}>已完成</button>
              </div>
              <button className="rt-btn rt-btn-mini" onClick={() => status.groupId && void loadEntries(status.groupId, tab)}>刷新</button>
            </div>
            {groupMode !== '' ? (
              <div className="rt-row" style={{ marginTop: 6 }}>
                <input
                  className="rt-input"
                  style={{ width: 220 }}
                  type="text"
                  value={groupInput}
                  placeholder={groupMode === 'create' ? '新工作空间名' : '改名为什么'}
                  onChange={(e) => setGroupInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void saveGroup()}
                />
                <button className="rt-btn rt-btn-primary rt-btn-mini" onClick={() => void saveGroup()}>确定</button>
                <button className="rt-btn rt-btn-mini" onClick={() => setGroupMode('')}>取消</button>
              </div>
            ) : null}
          </div>

          {loading ? <div className="rt-muted">加载中…</div> : null}
          {!loading && entries.length === 0 ? (
            <div className="rt-muted">
              {tab === 'open' ? '（空）——点「共享一条任务」发一条，或在 rt 面板录入' : '（空）'}
            </div>
          ) : null}
          {entries.map((e) => (
            <div className="rt-entry" key={e.id}>
              <div className="rt-card-head">
                <span className="rt-card-title">{e.title}</span>
                <span className="rt-badge">#{e.id}</span>
                {e.images.length ? <span className="rt-badge rt-badge-img">🖼 {e.images.length}</span> : null}
                <span style={{ flex: 1 }} />
                <span className="rt-meta">{e.createdBy} · {e.createdAt.slice(5, 16).replace('T', ' ')}</span>
                {e.status === 'open' ? (
                  <>
                    <button className="rt-btn rt-btn-small" onClick={() => setEditor({ mode: 'edit', entry: e })}>编辑</button>
                    <button className="rt-btn rt-btn-small" onClick={() => void deleteEntry(e.id)}>删除</button>
                  </>
                ) : null}
              </div>
              {e.text ? (
                <div className="rt-md-preview rt-text" dangerouslySetInnerHTML={{ __html: renderMd(e.text, status.baseUrl) }} />
              ) : null}
              {e.status === 'done' && e.doneNote ? <div className="rt-done-note">✓ {e.doneNote}</div> : null}
              {e.status === 'open' ? (
                <div className="rt-row" style={{ marginTop: 4 }}>
                  <button className="rt-btn rt-btn-small" disabled={importing !== 0} onClick={() => void importOne(e.id)}>
                    {importing === e.id ? '导入中…' : '创建本地任务'}
                  </button>
                  {e.images.length ? <span className="rt-meta">图片 {e.images.length} 张随任务自动挂附件</span> : null}
                </div>
              ) : null}
            </div>
          ))}

          {editor ? (
            <EntryEditor
              mode={editor.mode}
              initialTitle={editor.entry?.title || ''}
              initialText={editor.entry?.text || ''}
              rtBase={status.baseUrl}
              busy={editorBusy}
              onSave={(draft) => void saveEntry(draft)}
              onCancel={() => setEditor(null)}
              uploadImage={uploadImage}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
