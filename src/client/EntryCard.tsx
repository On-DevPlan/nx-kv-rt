// 看板卡片：默认只显示标题（+图片数角标），点击标题/箭头展开正文与缩略图。
// 图片容易把卡片撑高，折叠后一屏能看更多条目。
import { useMemo, useState } from 'react';
import type { RtEntry } from '../shared/types.js';
import { renderMd } from './md.js';

export default function EntryCard({
  entry,
  rtBase,
  importing,
  canClaim,
  onPreview,
  onEdit,
  onDelete,
  onImport,
  onReopen,
}: {
  entry: RtEntry;
  rtBase: string;
  importing: boolean;
  /** 只有在「从远程任务列表创建」入口里才显示领取（设置页不知道落到哪个 topic）。 */
  canClaim: boolean;
  onPreview: (images: Array<{ src: string; alt: string }>, index: number) => void;
  onEdit: () => void;
  onDelete: () => void;
  onImport: () => void;
  onReopen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const html = useMemo(() => (entry.text ? renderMd(entry.text, rtBase) : ''), [entry.text, rtBase]);
  const images = entry.images.map((img) => ({
    ...img,
    src: /^https?:\/\//.test(img.id) ? img.id : `${rtBase}/files/${img.id}`,
  }));
  const created = entry.createdAt ? entry.createdAt.slice(5, 16).replace('T', ' ') : '';
  const doneAt = entry.doneAt ? entry.doneAt.slice(5, 16).replace('T', ' ') : '';
  const receipt = entry.status === 'done' && entry.doneNote ? entry.doneNote : '';
  const shortAuthor = String(entry.createdBy || '—').split('@')[0] || '—';
  const hasDetail = !!entry.text || images.length > 0;
  // 正文里已内联同一批图片（fileIds 源自正文）：不再额外渲染缩略条，避免重复且撑高卡片。
  const bodyHasImages = /!\[[^\]]*\]\([^)]*\/files\//.test(entry.text || '');

  return (
    <article className={`rt-card2${open ? ' is-open' : ''}`}>
      <div className="rt-card2-head">
        <button
          type="button"
          className="rt-card2-toggle"
          title={open ? '收起' : '展开正文'}
          aria-expanded={open}
          disabled={!hasDetail}
          onClick={(e) => {
            e.stopPropagation();
            setOpen((v) => !v);
          }}
        >
          <span className={`rt-caret${open ? ' is-open' : ''}`}>›</span>
        </button>
        <h3 className="rt-card2-title" onClick={() => hasDetail && setOpen((v) => !v)} onDoubleClick={onEdit}>
          {entry.title}
        </h3>
        {images.length ? <span className="rt-card2-imgcount">图 {images.length}</span> : null}
        <span className="rt-card2-id">#{entry.id}</span>
      </div>

      {open && html ? <div className="rt-card2-body" dangerouslySetInnerHTML={{ __html: html }} /> : null}
      {open && images.length && !bodyHasImages ? (
        <div className="rt-card2-imgs">
          {images.slice(0, 3).map((img, i) => (
            <button
              key={`${img.id}-${i}`}
              type="button"
              className="rt-thumb"
              title={`预览 ${img.name}`}
              onClick={() =>
                onPreview(
                  images.map((x) => ({ src: x.src, alt: x.name || '图片' })),
                  i,
                )
              }
            >
              <img src={img.src} alt={img.name} loading="lazy" />
            </button>
          ))}
          {images.length > 3 ? (
            <button
              type="button"
              className="rt-thumb rt-thumb-more"
              title={`还有 ${images.length - 3} 张`}
              onClick={() => onPreview(images.map((x) => ({ src: x.src, alt: x.name || '图片' })), 3)}
            >
              +{images.length - 3}
            </button>
          ) : null}
        </div>
      ) : null}

      {entry.status === 'done' ? (
        <div className="rt-card2-note">✓ 完成于{doneAt ? ` ${doneAt}` : ''}{receipt ? ` · ${receipt}` : ''}</div>
      ) : null}

      <div className="rt-card2-foot">
        <span className="rt-card2-meta" title={entry.createdBy || ''}>{shortAuthor} · 创建于 {created}</span>
        <span style={{ flex: 1 }} />
        {entry.status === 'open' ? (
          <>
            {canClaim ? (
              <button className="rt-card2-act rt-card2-act-primary" onClick={onImport} disabled={importing}>
                {importing ? '导入中…' : '领取到本机'}
              </button>
            ) : null}
            <button className="rt-card2-act" onClick={onEdit}>编辑</button>
            <button className="rt-card2-act rt-card2-act-danger" onClick={onDelete}>删除</button>
          </>
        ) : (
          <>
            <button className="rt-card2-act" onClick={onReopen}>退回待办</button>
            <button className="rt-card2-act rt-card2-act-danger" onClick={onDelete}>删除</button>
          </>
        )}
      </div>
    </article>
  );
}