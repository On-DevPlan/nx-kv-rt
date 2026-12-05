// 条目编辑弹窗：标题 + vditor（IR 即时渲染，实时预览，贴图直传 rt 附件仓）。
// 新建与编辑共用；vditor dist 从参考仓库 npm 包 1:1 迁入，运行时按需装载。
import { useEffect, useRef, useState } from 'react';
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
  onSave: (draft: EntryDraft) => Promise<void> | void;
  onCancel: () => void;
  uploadImage: (file: File) => Promise<string>;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [saving, setSaving] = useState(false);
  const getValueRef = useRef<(() => Promise<string>) | null>(null);

  /** 关闭前确认：标题或正文有改动才提示。 */
  async function cancel() {
    const text = getValueRef.current ? await getValueRef.current() : initialText;
    const dirty = title.trim() !== initialTitle.trim() || text !== initialText;
    if (dirty && !window.confirm('改动还没保存，确定关闭？')) return;
    onCancel();
  }

  const savingRef = useRef(false);

  async function save() {
    // 防重复提交：Ctrl+Enter 连按 / 与按钮同时触发时会重复建条目。
    if (savingRef.current || busy) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const text = getValueRef.current ? await getValueRef.current() : initialText;
      await onSave({ title: title.trim(), text });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void save();
      }
      if (e.key === 'Escape') void cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="rt-modal-mask">
      <div className="rt-modal">
        <div className="rt-row">
          <input
            className="rt-input"
            style={{ flex: 1, fontWeight: 600 }}
            type="text"
            value={title}
            placeholder="标题（必填）"
            autoFocus
            onChange={(e) => setTitle(e.target.value)}
          />
          <button className="rt-btn rt-btn-small" onClick={() => void cancel()}>取消</button>
          <button
            className="rt-btn rt-btn-primary rt-btn-small"
            disabled={busy || saving || !title.trim()}
            onClick={() => void save()}
          >
            {busy || saving ? '保存中…' : mode === 'create' ? '创建' : '保存'}
          </button>
        </div>
        <VditorEditor
          initialValue={initialText}
          uploadImage={uploadImage}
          height={300}
          onReady={(getValue) => {
            getValueRef.current = getValue;
          }}
        />
      </div>
    </div>
  );
}
