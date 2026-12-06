// 「从远程任务列表创建」的公共导入流：先落本地（建任务 + 逐张挂附件），再标远程完成。
// 顺序沿用 nx-kv 历史版远程导入的刻意设计：反过来一旦本地写失败，任务两头都没了。
//
// 建任务必须走宿主 createDraft：它会刷新前端队列缓存，否则自建的任务在页面上「找不到」。
// 代价是编辑页在挂附件之前就打开了（正文里还没有图），所以挂完附件要刷新一次页面。
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';

export interface PreparedEntry {
  entry: { id: number; title: string; text: string; images: Array<{ id: string; name: string }> };
  images: Array<{ path: string; name: string }>;
  title: string;
  body: string;
}

export interface ImportResult {
  taskId: number;
  failures: string[];
  markedDone: boolean;
}

/** 本地队列显示名（done note 里写「被哪个队列领走」）。 */
export function queueNameOf(api: PluginClientApi): string {
  return String(api.ctx.topic?.name || api.ctx.dirKey || api.ctx.topicKey || '本队列');
}

export async function importRemoteEntry(
  api: PluginClientApi,
  entryId: number,
  onStep?: (msg: string) => void,
): Promise<ImportResult> {
  onStep?.('下载远程图片…');
  const prepared = (await api.rpc('prepare', { entryId })) as PreparedEntry;

  onStep?.('创建本地任务…');
  // 远程图片改由本地附件承载：先摘掉正文里的图片语法，避免宿主再按 URL 挂一份。
  let body = prepared.body;
  if (prepared.images.length) {
    body = body.replace(/!\[[^\]]*\]\([^)]*\/files\/[^)]*\)/g, '');
    body = body.replace(/\n{3,}/g, '\n\n').trim();
  }
  // 用宿主的 createDraft：它负责刷新前端队列缓存并打开任务页。
  const created = await api.createDraft({ title: prepared.title, body }, { status: 'pending' });
  if (!created) throw new Error('本地任务创建失败（正文为空或落点无效）');
  const taskId = created.id;

  const failures: string[] = [];
  // attach 按「cwd 或主题 key」定位任务；不带定位时服务端按自己进程的 cwd 找，必然 404。
  const locate: Record<string, string> = api.ctx.cwd
    ? { cwd: api.ctx.cwd }
    : { key: String(api.ctx.topicKey || api.ctx.dirKey || '') };
  for (const img of prepared.images) {
    onStep?.(`挂附件 ${img.name}…`);
    try {
      const res = await fetch('/api/localtasks/attach', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: taskId, ...locate, path: img.path, name: img.name, kind: 'image' }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        failures.push(`${img.name}: ${String(data.message || `HTTP ${res.status}`)}`);
      }
    } catch (e) {
      failures.push(`${img.name}: ${String((e as Error)?.message || e)}`);
    }
  }

  // 编辑页是 createDraft 打开后、挂附件之前加载的，正文还是「无图」的旧快照。
  // 附件全部落库后刷新一次，让正文里的内嵌图片显示出来。
  const needsReload = prepared.images.length > 0;

  // 暂存图片已挂到本机附件仓，清掉下载目录（失败不影响结果）。
  void api.rpc('cleanupPrepare', { entryId }).catch(() => undefined);

  const queue = queueNameOf(api);
  onStep?.('回填远程完成…');
  let markedDone = false;
  const note = `已导入到本地队列「${queue}」#${taskId}${failures.length ? `（${failures.length} 张图片未挂上）` : ''}`;
  // 回填是幂等的：失败重试一次，仍失败由调用方明确提示（不能静默，否则会被再次领取）。
  for (let attempt = 0; attempt < 2 && !markedDone; attempt++) {
    try {
      await api.rpc('markDone', { entryId, note });
      markedDone = true;
    } catch {
      // 第一次失败等一下再试
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
    }
  }
  if (needsReload) {
    // 先把远程回填做完再刷新，避免 fetch 被导航中断。
    window.setTimeout(() => window.location.reload(), 200);
  }
  return { taskId, failures, markedDone };
}