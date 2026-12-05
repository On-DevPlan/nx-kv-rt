// vditor 的 React 包装：挂载 IR（即时渲染）实例；上传走插件 rpc 转发到 rt 附件接口。
import { useEffect, useRef } from 'react';
import { loadVditor } from './vditor-loader.js';

export default function VditorEditor({
  initialValue,
  uploadImage,
  height = 300,
  onReady,
}: {
  initialValue: string;
  /** 文件 → 可访问的图片 URL（rt 侧 /images/<id>）。 */
  uploadImage: (file: File) => Promise<string>;
  height?: number;
  /** 实例就绪后回调，拿到 getValue（异步取当前 md 原文）。 */
  onReady?: (getValue: () => Promise<string>) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const uploadRef = useRef(uploadImage);
  uploadRef.current = uploadImage;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  useEffect(() => {
    let dead = false;
    let instance: any = null;
    (async () => {
      await loadVditor();
      if (dead || !ref.current) return;
      const Vditor = (window as any).Vditor;
      instance = new Vditor(ref.current, {
        mode: 'ir',
        height,
        cache: { enable: false },
        value: initialValue || '',
        placeholder: '直接写 markdown；贴图自动上传为附件',
        toolbar: [],
        // 上传走插件自己的通道（rpc → rt /api/images），不依赖 vditor 内置的表单上传。
        upload: {
          url: '/noop',
          handler: async (files: File[]): Promise<string | null> => {
            const lines: string[] = [];
            for (const file of files) {
              try {
                const url = await uploadRef.current(file);
                lines.push(`![${file.name}](${url})`);
              } catch (e) {
                return String((e as Error)?.message || e);
              }
            }
            return lines.length ? lines.join('\n') : null;
          },
        },
        after: () => {
          if (!dead) readyRef.current?.(() => instance.getValue());
          // 工具栏已隐藏：接管「粘贴/拖入图片」，上传后即时插入并预览。
          const el = ref.current;
          if (!el) return;
          const insertFiles = async (files: File[]) => {
            for (const f of files) {
              if (!f.type.startsWith('image/')) continue;
              try {
                const url = await uploadRef.current(f);
                instance.insertValue(`\n![${f.name}](${url})\n`);
              } catch (e) {
                console.warn('[nx-kv-rt] 贴图失败:', (e as Error)?.message || e);
              }
            }
          };
          const onPaste = (e: ClipboardEvent) => {
            const files = Array.from(e.clipboardData?.files || []);
            if (!files.some((f) => f.type.startsWith('image/'))) return;
            e.preventDefault();
            e.stopPropagation();
            void insertFiles(files);
          };
          const onDrop = (e: DragEvent) => {
            const files = Array.from(e.dataTransfer?.files || []);
            if (!files.some((f) => f.type.startsWith('image/'))) return;
            e.preventDefault();
            e.stopPropagation();
            void insertFiles(files);
          };
          el.addEventListener('paste', onPaste, true);
          el.addEventListener('drop', onDrop, true);
        },
      });
    })();
    return () => {
      dead = true;
      try {
        instance?.destroy?.();
      } catch {
        // 实例可能尚未建好
      }
    };
    // initialValue 只在挂载时生效（弹窗每次新建实例，编辑器自己维护内容）。
  }, [height]);

  return <div ref={ref} className="rt-vditor" />;
}
