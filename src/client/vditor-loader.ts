// vditor 装载器：dist 从参考仓库（vanessa219/vditor）npm 包 1:1 迁入插件 assets，
// 运行时按需注入 css/js，不做任何打包改造（保持上游字节级原样）。
let loading: Promise<void> | null = null;

export function loadVditor(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    const base = '/plugins/nx-kv-rt/assets/vditor';
    if (!document.querySelector(`link[data-vditor="1"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `${base}/index.css`;
      link.dataset.vditor = '1';
      document.head.appendChild(link);
    }
    if (!(window as any).Vditor) {
      await new Promise<void>((resolve, reject) => {
        const s = document.createElement('script');
        s.src = `${base}/index.min.js`;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('vditor 脚本加载失败'));
        document.head.appendChild(s);
      });
    }
    if (!(window as any).Vditor) throw new Error('vditor 未注册到 window');
  })().catch((e) => {
    // 加载失败不能把 rejected promise 缓存住，否则整页生命周期内编辑器再也打不开。
    loading = null;
    throw e;
  });
  return loading;
}

declare global {
  interface Window {
    Vditor?: any;
  }
}
