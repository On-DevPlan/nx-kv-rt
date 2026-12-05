// 「远程任务」设置页：OIDC 统一登录 + 工作空间 CRUD/切换 + 共享任务 CRUD（md 编辑器）。
import { useCallback, useEffect, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { RtEntry, RtGroup } from '../shared/types.js';
import { importRemoteEntry } from './import-flow.js';
import LoginCard from './LoginCard.js';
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

  // 编辑器贴图：base64 走 rpc 传 rt 附件仓，插入绝对地址（列表/rt 面板都能渲染）。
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

  async function saveGroup() {
    const name = groupInput.trim();
    if (!name) return;
    setErr('');
    try {
      if (groupMode === 'create') {
        const r = (await api.rpc('createGroup', { name })) as { groups: RtGroup[]; group: RtGroup };
        setStatus((s) => (s ? { ...s, groups: r.groups, groupId: r.group.id } : s));
        await api.rpc('setGroup', { groupId: r.group.id });
        setMsg(`已创建工作空间「${name}」`);
      } else if (groupMode === 'rename' && status?.groupId) {
        const r = (await api.rpc('renameGroup', { groupId: status.groupId, name })) as { groups: RtGroup[] };
        setStatus((s) => (s ? { ...s, groups: r.groups } : s));
        setMsg(`已改名为「${name}」`);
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
        setMsg(`条目 #${editor.entry.id} 已更新`);
      } else {
        const r = (await api.rpc('saveEntry', {
          groupId: status?.groupId || 0,
          title: draft.title,
          text: draft.text,
        })) as { entry: RtEntry };
        setMsg(`已共享 #${r.entry.id}「${r.entry.title}」`);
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
    if (!window.confirm(`删除远程条目 #${entryId}？（图片记录一并删除）`)) return;
    setErr('');
    try {
      await api.rpc('deleteEntry', { entryId });
      setMsg(`条目 #${entryId} 已删除`);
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
      setMsg(`远程条目 #${entryId} → 本地任务 #${result.taskId}${imgNote}`);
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
      {msg ? <div className="rt-ok">{msg}</div> : null}

      {!status?.authed ? (
        <>
          {status?.error ? <div className="rt-error">远程服务暂不可达：{status.error}</div> : null}
          <LoginCard api={api} baseUrl={status?.baseUrl || ''} onError={setErr} />
          <div className="rt-card">
            <button className="rt-btn rt-btn-small" onClick={() => setShowAdvanced((v) => !v)}>
              {showAdvanced ? '收起高级设置' : '高级设置（改服务地址）'}
            </button>
            {showAdvanced ? (
              <div className="rt-form" style={{ marginTop: 8 }}>
                <label className="rt-field">
                  <span>远程服务地址（默认 {status?.defaultBaseUrl || '—'}；留空 = 用默认）</span>
                  <input
                    className="rt-input"
                    type="text"
                    value={baseUrlInput}
                    placeholder="默认已写死，连别的实例时才改"
                    onChange={(e) => setBaseUrlInput(e.target.value)}
                  />
                </label>
                <button className="rt-btn" onClick={() => void saveBaseUrl()}>保存地址</button>
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <div className="rt-card">
            <div className="rt-card-head">
              <span className="rt-card-title">登录态</span>
              <span className="rt-badge rt-badge-open">已登录 · {status.user}</span>
              <span style={{ flex: 1 }} />
              <button className="rt-btn rt-btn-small" onClick={() => void logout()}>退出登录</button>
            </div>
            <div className="rt-meta" style={{ marginTop: 6 }}>
              统一登录平台 {status.mode === 'oidc' ? 'OIDC' : status.mode || '—'} · 远程服务 {status.baseUrl}
            </div>
          </div>

          <div className="rt-card">
            <div className="rt-card-head">
              <span className="rt-card-title">工作空间</span>
              <div className="rt-head-actions">
                <select className="rt-select" value={status.groupId} onChange={(e) => void switchGroup(Number(e.target.value))}>
                  {(status.groups || []).map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
                {groupMode === '' ? (
                  <>
                    <button className="rt-btn rt-btn-small" onClick={() => { setGroupMode('create'); setGroupInput(''); }}>新建</button>
                    {currentGroup ? (
                      <>
                        <button className="rt-btn rt-btn-small" onClick={() => { setGroupMode('rename'); setGroupInput(currentGroup.name); }}>重命名</button>
                        <button className="rt-btn rt-btn-small" onClick={() => void deleteGroup()}>删除</button>
                      </>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
            {groupMode !== '' ? (
              <div className="rt-row" style={{ marginTop: 8 }}>
                <input
                  className="rt-input"
                  style={{ width: 240 }}
                  type="text"
                  value={groupInput}
                  placeholder={groupMode === 'create' ? '新工作空间名' : '改名为什么'}
                  onChange={(e) => setGroupInput(e.target.value)}
                />
                <button className="rt-btn rt-btn-primary rt-btn-small" onClick={() => void saveGroup()}>确定</button>
                <button className="rt-btn rt-btn-small" onClick={() => setGroupMode('')}>取消</button>
              </div>
            ) : null}
          </div>

          <div className="rt-card">
            <div className="rt-card-head">
              <span className="rt-card-title">共享任务</span>
              <span className="rt-badge">{currentGroup ? currentGroup.name : '—'}</span>
              <span style={{ flex: 1 }} />
              <button
                className="rt-btn rt-btn-primary rt-btn-small"
                onClick={() => setEditor({ mode: 'create' })}
                disabled={!status.groupId}
              >
                共享一条任务
              </button>
              <div className="rt-seg">
                <button className={tab === 'open' ? 'active' : ''} onClick={() => void switchTab('open')}>未领取</button>
                <button className={tab === 'done' ? 'active' : ''} onClick={() => void switchTab('done')}>已完成</button>
              </div>
              <button className="rt-btn rt-btn-small" onClick={() => status.groupId && void loadEntries(status.groupId, tab)}>刷新</button>
            </div>
            {loading ? <div className="rt-muted">加载中…</div> : null}
            {!loading && entries.length === 0 ? <div className="rt-muted">（空）</div> : null}
            {entries.map((e) => (
              <div className="rt-entry" key={e.id}>
                <div className="rt-card-head">
                  <span className="rt-card-title">{e.title}</span>
                  <span className="rt-badge">#{e.id}</span>
                  {e.status === 'done' ? <span className="rt-badge">已完成</span> : null}
                  <span style={{ flex: 1 }} />
                  {e.status === 'open' ? (
                    <>
                      <button className="rt-btn rt-btn-small" onClick={() => setEditor({ mode: 'edit', entry: e })}>编辑</button>
                      <button className="rt-btn rt-btn-small" onClick={() => void deleteEntry(e.id)}>删除</button>
                    </>
                  ) : null}
                </div>
                <div className="rt-meta">
                  {e.createdBy} · {e.createdAt.slice(0, 16).replace('T', ' ')}
                  {e.images.length ? ` · 图片 ${e.images.length} 张` : ''}
                </div>
                {e.text ? (
                  <div
                    className="rt-md-preview rt-text"
                    dangerouslySetInnerHTML={{ __html: renderMd(e.text, status.baseUrl) }}
                  />
                ) : null}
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
}
