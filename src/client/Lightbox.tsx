// 图片灯箱：点击卡片缩略图后全屏预览（Esc / 点击遮罩关闭）。
import { useEffect } from 'react';

export default function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="rt-lightbox" onClick={onClose} role="dialog" aria-label="图片预览">
      <button className="rt-lightbox-close" onClick={onClose} aria-label="关闭预览">✕</button>
      <img src={src} alt={alt} onClick={(e) => e.stopPropagation()} />
      <div className="rt-lightbox-hint">点击任意处或按 Esc 关闭</div>
    </div>
  );
}
