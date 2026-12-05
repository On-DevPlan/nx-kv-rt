# nx-kv-rt

nx-kv 的**远程共享任务**：一个仓库、一个 npm 包、两半能力——

1. **远程服务**（`nx-kv-rt serve`）：独立部署的共享任务条目服务。所有条目在同一个主题（「共享任务」）下、按工作空间（group）分组，只有 open / done 两态。它的唯一价值就是**数据展示 + 快速共享**：任何浏览器打开面板就能看、就能发；谁把条目领走了，条目就标 done 并写明被哪个队列领走。
2. **nx-kv 插件**（`nx-kv plugin add nx-kv-rt`）：占 nx-kv 新建页的 `pretask` 面板入口——「远程共享任务…」。选一条远程条目 → **远程图片自动下载到本机 → 创建真实任务并逐张自动挂为附件 → 远程条目标 done**。顺序刻意是**先落本地、再标远程完成**：反过来一旦本地写失败，任务就两头都没了（这条设计沿用 nx-kv 历史版远程导入）。pretask 的生命周期只结束于任务的编辑页面板。

登录走 **OIDC 统一登录**（对接 go-ah / auth-hub），面板人登录、插件和脚本用签发的接入令牌（PAT）。

## 安装

远程服务（一台服务器或本机）：

```bash
npx nx-kv-rt serve --port 8910                       # dev 本地登录（本机调试）
npx nx-kv-rt serve --auth oidc \
  --oidc-issuer https://sso.example.com \
  --oidc-client-id nx-kv-rt                          # OIDC 统一登录（生产）
```

数据落在 `~/.nx-kv-rt/`（`NX_RT_HOME` 可改根目录），零第三方依赖（node:sqlite，Node ≥ 22.13）。

nx-kv 这边（插件）：

```bash
nx-kv plugin add nx-kv-rt        # 从 npm 安装并登记；或 plugin add <本仓库目录>
# 重启 nx-kv serve → 侧栏出现「远程任务」，新建页 ▾ 出现「远程共享任务…」
```

## 用起来是什么样

1. **共享方**：浏览器打开远程面板 →（OIDC 或本地登录）→ 「共享一条任务」：标题 + 正文 + 截图。
2. **领取方**：nx-kv 面板 →「远程任务」设置页 → 填服务地址 + 接入令牌（面板「接入令牌」页签发，一次性显示）→ 选工作空间。
3. **领取方**：新建页 ▾ →「远程共享任务…」→ 挑一条 → **创建本地任务**：图片下载到 `~/.nx-kv/attachments/rt/<条目id>/`、任务带附件进队列，远程那条转 done（note 写「已导入到本地队列「X」#N」）。

## CLI

```bash
nx-kv-rt serve    [--port 8910] [--home DIR] [--auth oidc|dev] [--oidc-issuer … --oidc-client-id …]
nx-kv-rt status
nx-kv-rt group add <名称> | group list
nx-kv-rt token add <名称>                # 接入令牌，只显示一次
nx-kv-rt entry add --group <id|名> --title … [--text …] [--image path…]
```

OIDC 也可以写进 `~/.nx-kv-rt/config.json`：

```json
{ "auth": "oidc", "oidc": { "issuer": "https://sso.example.com", "clientId": "nx-kv-rt" } }
```

## HTTP API（Bearer PAT 或面板 session）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/whoami` | 登录态自检（模式 / 用户 / via） |
| GET · POST | `/api/groups` | 工作空间列表 / 新建 |
| GET · POST | `/api/entries` | 条目列表（`?groupId=&status=open|done`）/ 共享一条 |
| POST | `/api/entries/:id/done` | 标记完成（`{ note }`，领取回填） |
| POST | `/api/images` | 传图（`{ name, contentType, dataB64 }`），建条目时用 `imageIds` 挂上 |
| GET | `/images/:id` | 取图（面板 cookie / 插件 Bearer） |
| GET · POST · DELETE | `/api/tokens` | 接入令牌管理（仅面板 session） |
| GET | `/auth/login` → `/auth/callback` | OIDC 授权码 + PKCE；`POST /api/dev/login` 仅 dev 模式 |

## 开发

```bash
pnpm install
pnpm build        # 插件 server（单文件 ESM）+ client（IIFE）+ rt 服务 + 面板静态
pnpm test         # rt 存储层 + 插件↔服务端到端（进程内真 HTTP）
nx-kv plugin dev . --check   # 插件契约检查（清单 / 产物 / 加载 / RPC / 迁移）
```

React / ReactDOM 由宿主通过全局注入，不打进插件 bundle；SDK（`nx-kv/plugin-sdk`）构建期内联，发布包运行期只要求宿主 API `^1` 匹配。

## 设计口径

- **远程不做队列语义**：条目只有 open/done。队列、编排、附件仓都是本机 nx-kv 的事，远程只记录与展示。
- **单一主题**：远程所有条目都在「共享任务」主题下，靠 group 分工作空间——数据展示口径统一。
- **附件只落本地**：远程条目的图片在「创建本地任务」时才下载到本机附件仓；远程只存原图。
- **认证分工**：人的登录 = OIDC（go-ah）；插件 / 脚本 = PAT（Bearer）。PAT 只能由面板 session 签发。
- **失败语义**：本地任务落了、远程标失败 → 条目留在 open，面板明说「可在远程面板手动完成」；绝不回滚本地任务。

## License

MIT
