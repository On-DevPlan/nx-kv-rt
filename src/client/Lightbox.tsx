// 图片灯箱：全屏预览，多图可左右切换（←/→），Esc 或点击遮罩关闭。
import { useEffect } from 'react';

export interface LightboxItem {
  src: string;
  alt: string;
}

export default function Lightbox({
  images,
  index,
  onIndex,
  onClose,
}: {
  images: LightboxItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const cur = images[index];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
      if (e.key === 'ArrowRight' && index < images.length - 1) onIndex(index + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, images.length, onClose, onIndex]);

  if (!cur) return null;
  return (
    <div className="rt-lightbox" onClick={onClose} role="dialog" aria-label="图片预览">
      <button className="rt-lightbox-close" onClick={onClose} aria-label="关闭预览">✕</button>
      {index > 0 ? (
        <button className="rt-lightbox-nav rt-lightbox-prev" onClick={(e) => { e.stopPropagation(); onIndex(index - 1); }} aria-label="上一张">‹</button>
      ) : null}
      <img src={cur.src} alt={cur.alt} onClick={(e) => e.stopPropagation()} />
      {index < images.length - 1 ? (
        <button className="rt-lightbox-nav rt-lightbox-next" onClick={(e) => { e.stopPropagation(); onIndex(index + 1); }} aria-label="下一张">›</button>
      ) : null}
      <div className="rt-lightbox-hint">
        {images.length > 1 ? `${index + 1} / ${images.length} · ` : ''}点击任意处或按 Esc 关闭
      </div>
    </div>
  );
}
