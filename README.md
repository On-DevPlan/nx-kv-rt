# nx-kv-rt

nx-kv 的**远程共享任务**插件：把 devctr 后端 KV 模块里的共享条目搬进本机队列。

**不跑任何独立服务**——远程就是现成的 [dev_ctr_hello](http://47.110.80.47:8988)：

| 能力 | 来源 |
|---|---|
| 登录 | goah 统一登录（OIDC 授权码 + PKCE），授权码交给 devctr `POST /api/v1/user/oidc/callback` 换本系统 JWT |
| 工作空间（组） | devctr `GET/POST/PATCH/DELETE /api/v1/groups` |
| 共享条目 | devctr KV：`todo:open` / `todo:done` 中 topic=「共享任务」的条目（与个人清单共存，旧 Flutter 客户端可见） |
| 图片 | devctr 图床 `POST /api/v1/files` → `/files/<fileId>` |

## 安装

```bash
nx-kv plugin add nx-kv-rt        # 或 plugin add <本仓库目录>
# 重启 nx-kv serve → 侧栏「远程任务」+ 新建页「从远程任务列表创建…」
```

## 用起来

1. 「远程任务」页点 **统一登录** → 跳 goah 登录授权 → 回跳自动换 devctr JWT（免贴令牌）。
2. 选/建工作空间（= devctr 组；组间清单隔离，头部会显示「共享 N 人」）。
3. **看板**：待办 / 已完成两列，卡片可拖拽流转（拖到已完成 = 完成，拖回 = 退回）；
   完成卡可「退回待办 / 删除」。
4. **新建任务**：弹窗里用 vditor 即时渲染写 md；粘贴或拖入图片自动上传 devctr 图床，
   正文里立刻出图；标题 Enter/自动聚焦，Ctrl+Enter 保存。
5. **图片预览**：卡片缩略图点击进全屏灯箱（多图 ←/→ 切换，Esc 关闭）。
6. **搜索**：头部按标题/正文/作者过滤。
7. 领取方：新建页 ▾ →「从远程任务列表创建…」→ 图片自动下载挂为附件 → 建本地任务 →
   远程条目转已完成（回执写明被哪个队列领走，先落本地再标远程）。

## 常见问题

- **工作空间和「共享」是什么关系？** 工作空间就是 devctr 的组：组内成员看到同一份清单，
  KV 按 groupId 分命名空间，组间互不可见。所以页面里没有「共享」这个动作，只有「新建任务」。
- **「领取到本机」会做什么？** 把远程条目搬成本机队列里的真实任务（图片下载后挂为本地附件），
  远程那条转「已完成」，完成回执写明被哪个队列、哪一号任务领走。先落本地、再标远程。
- **「退回待办」是撤销完成**，不是重新领取；条目回到左列，doneAt/回执清空。
- **登录过期了怎么办？** 插件会探测到 401 并清掉登录态，页面回到登录卡，重新点「统一登录」即可。
- **记住的工作空间被删了？** 下次进页面会自动回落到第一个可用组，不会一直报 permission denied。
- **图片存哪儿？** 上传到 devctr 图床（`/api/v1/files`），正文里是绝对地址；领取到本机时
  下载到 `~/.nx-kv/attachments/rt/<条目id>/` 再挂到本地任务。

## 开发

```bash
pnpm install
pnpm build        # 插件 server（单文件 ESM）+ client（IIFE）+ vditor dist 复制
pnpm test         # 假 devctr 后端进程内端到端（OIDC/组 CRUD/KV CRUD/图床/领取回填）
nx-kv plugin dev . --check
```

默认地址写死 `http://47.110.80.47:8988`（`NX_RT_DEFAULT_BASE_URL` 可覆盖）；
issuer / client_id 由 devctr 的 oidc/config 下发，插件不硬编码。

## License

MIT
