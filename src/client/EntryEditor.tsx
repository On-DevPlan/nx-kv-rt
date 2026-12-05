// 条目编辑弹窗：标题 + vditor（IR 即时渲染，实时预览，贴图直传 rt 附件仓）。
// 新建与编辑共用；vditor dist 从参考仓库 npm 包 1:1 迁入，运行时按需装载。
import { useRef, useState } from 'react';
import VditorEditor from './VditorEditor.js';

export interface EntryDraft {
  title: string;
  text: string;
}

export default function EntryEditor({
  mode,
  initialTitle,
  initialText,
  rtBase,
  busy,
  onSave,
  onCancel,
  uploadImage,
}: {
  mode: 'create' | 'edit';
  initialTitle: string;
  initialText: string;
  rtBase: string;
  busy: boolean;
  onSave: (draft: EntryDraft) => void;
  onCancel: () => void;
  uploadImage: (file: File) => Promise<string>;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [saving, setSaving] = useState(false);
  const getValueRef = useRef<(() => Promise<string>) | null>(null);

  async function save() {
    setSaving(true);
    try {
      const text = getValueRef.current ? await getValueRef.current() : initialText;
      await onSave({ title: title.trim(), text });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rt-modal-mask">
      <div className="rt-modal">
        <div className="rt-card-head">
          <span className="rt-card-title">{mode === 'create' ? '共享一条任务' : '编辑远程条目'}</span>
          <span style={{ flex: 1 }} />
          <button className="rt-btn rt-btn-small" onClick={onCancel}>关闭</button>
        </div>
        <label className="rt-field" style={{ marginTop: 8 }}>
          <span>标题（必填）</span>
          <input className="rt-input" type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <div className="rt-field">
          <span>正文（markdown · 即时渲染 · 直接贴图自动上传）</span>
          <VditorEditor
            initialValue={initialText}
            uploadImage={uploadImage}
            height={300}
            onReady={(getValue) => {
              getValueRef.current = getValue;
            }}
          />
        </div>
        <div className="rt-row">
          <button className="rt-btn rt-btn-primary" disabled={busy || saving || !title.trim()} onClick={() => void save()}>
            {busy || saving ? '保存中…' : mode === 'create' ? '共享' : '保存'}
          </button>
          <button className="rt-btn" onClick={onCancel}>取消</button>
        </div>
      </div>
    </div>
  );
}
