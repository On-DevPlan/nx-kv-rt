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

1. 「远程任务」页点 **OIDC 统一登录** → 跳 goah 登录授权 → 回跳自动换 devctr JWT（免贴令牌）。
2. 选工作空间（devctr 组，可新建 / 重命名 / 删除）；「共享一条任务」用 vditor 写 md
   （实时预览、贴图自动上传图床）。
3. 领取方：新建页 ▾ →「从远程任务列表创建…」→ 图片自动下载挂为附件 → 建本地任务 →
   远程条目 open → done（note 写明被哪个队列领走，先落本地再标远程）。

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
