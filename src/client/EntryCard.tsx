// 看板卡片：标题 + md 摘要 + 图片缩略（点击灯箱预览）+ 元信息 + 行内操作。
import { useMemo } from 'react';
import type { RtEntry } from '../shared/types.js';
import { renderMd } from './md.js';

export default function EntryCard({
  entry,
  rtBase,
  importing,
  onPreview,
  onEdit,
  onDelete,
  onImport,
  onReopen,
}: {
  entry: RtEntry;
  rtBase: string;
  importing: boolean;
  onPreview: (images: Array<{ src: string; alt: string }>, index: number) => void;
  onEdit: () => void;
  onDelete: () => void;
  onImport: () => void;
  onReopen: () => void;
}) {
  // 大正文/多卡片时避免每次 render 都重新 parse。
  const html = useMemo(() => (entry.text ? renderMd(entry.text, rtBase) : ''), [entry.text, rtBase]);
  const images = entry.images.map((img) => ({
    ...img,
    src: /^https?:\/\//.test(img.id) ? img.id : `${rtBase}/files/${img.id}`,
  }));
  const created = entry.createdAt ? entry.createdAt.slice(5, 16).replace('T', ' ') : '';
  const shortAuthor = String(entry.createdBy || '—').split('@')[0] || '—';
  const doneAt = entry.doneAt ? entry.doneAt.slice(5, 16).replace('T', ' ') : '';
  // 只有「被领走」这类回执值得展示；看板拖拽产生的空 note 不再渲染。
  const receipt = entry.status === 'done' && entry.doneNote ? entry.doneNote : '';
  return (
    <article className="rt-card2" onDoubleClick={onEdit} title="双击编辑">
      <div className="rt-card2-head">
        <h3 className="rt-card2-title">{entry.title}</h3>
        <span className="rt-card2-id">#{entry.id}</span>
      </div>
      {entry.status === 'open' && entry.text ? (
        <div className="rt-card2-body" dangerouslySetInnerHTML={{ __html: html }} />
      ) : null}
      {entry.status === 'open' && images.length ? (
        <div className="rt-card2-imgs">
          {images.slice(0, 3).map((img, i) => (
            <button
              key={img.id}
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
            <button className="rt-card2-act" onClick={onImport} disabled={importing}>
              {importing ? '导入中…' : '领取到本机'}
            </button>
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
