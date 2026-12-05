// node:sqlite 的 ExperimentalWarning 抑制（必须在 import node:sqlite 之前执行）。
// ESM 静态 import 会被提升，所以只有「先 import 一个装过滤器的模块」才能保证
// 过滤器先装好；只吞 ExperimentalWarning，其余 warning 照常打。
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w && w.name === 'ExperimentalWarning') return;
  const name = (w && w.name) || 'Warning';
  const message = (w && w.message) || String(w);
  console.error(`${name}: ${message}`);
});

export {};
