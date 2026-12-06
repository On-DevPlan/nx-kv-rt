# Changelog

本仓库遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.4.2] - 2026-12-06

### Fixed

- 插件声明的版本号与 package.json 对齐（0.4.1 发布时插件仍报 0.4.0）；
  构建期新增 `scripts/check-version.mjs` 闸门，两者不一致直接失败。


## [0.4.1] - 2026-12-06

### Fixed

- 绿色主题、卡片折叠、编辑窗放大、设置页隐藏领取、退回待办（#238）。
- pretask 中间页独立实现：只列待办 + filter 检索 + 领取后终止；无上下文禁止领取。
- 回填失败重试且不静默；切组竞态回滚；正文图片去重与链接主题色。
- CI 改为 npm Trusted Publishing（OIDC），不再使用 2FA-bypass token。


## [0.4.0] - 2026-12-06

### Changed

- **「远程任务」页重做**（#234）：两列看板（未领取 / 已完成，@dnd-kit 拖拽流转），
  头部收成一行（用户 · 工作空间 · 新建任务 · 刷新 · 退出），工作空间管理收进 ⋯ 菜单。
- **语义修正**：devctr 的组本身就是共享范围，动作从「共享一条任务」改为「新建任务」，
  空态文案同步；KV 读写带上 groupId，组间清单互不可见。
- **图片实时预览**：卡片内缩略图点击全屏灯箱（Esc/点击关闭）；编辑器接管粘贴/拖入
  图片，上传后即时插入预览（工具栏保持隐藏）。
- 条目作者显示真实登录者（此前恒为 shared）；登录名随 status 回填并落库（存储 v4）。
- 视觉参考 ve 前端：中性灰面 + #2563eb 强调色 + 6-8px 圆角 + 4/8/12/16 间距。

### Added

- 搜索（标题/正文/作者）与空结果提示；看板排序固定（待办按编号倒序、完成按完成时间倒序）。
- 多图灯箱：←/→ 与箭头切换、n/N 指示；卡片缩略图最多 3 张，超出显示 +N。
- 编辑器：标题自动聚焦、Esc 关闭、脏数据关闭确认、Ctrl/Cmd+Enter 保存。
- 无工作空间时的引导卡；空列可直接点击新建。
- 领取链路：远程图片先摘掉正文图片语法再挂本地附件（避免 URL+文件双挂），
  附件名取 markdown alt。

### Fixed

- 组内首次使用时 devctr 对不存在 KV key 回业务错误，按「空清单」处理。
- v3 迁移漏建 `user` 列导致旧库永远补不上，独立成 v4 迁移。
- 记住的工作空间被删/失去权限时自动回落第一个可用组；上传遇 permission denied
  回落个人空间重试。
- 中间页与设置页统一为同一实现（此前中间页是落后的旧 UI）。

## [0.3.0] - 2026-12-06

### Changed（Breaking）

- **架构重构：删除内置远程服务（`nx-kv-rt serve`）**。远程就是 **devctr 后端的 KV 模块**
  （`http://47.110.80.47:8988`，默认地址写死）：组 CRUD、KV 读写、图床全部用现成接口，
  不再自建服务、不再有 PAT 令牌体系。
- **登录改走 devctr 的 OIDC 接入**：插件拉起 goah 统一登录（client/id 由 devctr
  `GET /api/v1/user/oidc/config` 下发），授权码交给 devctr `POST /api/v1/user/oidc/callback`
  换本系统 JWT，之后全部 API 调用 Bearer 这个 JWT。
- **共享条目落 devctr KV**：`todo:open` / `todo:done` 里 topic=「共享任务」的条目，
  与个人清单共存（旧 Flutter 客户端零成本可见）；id 扫 open+freeze 分配、topic 写
  `todo:topics`、先主数据后辅助——沿用既有数据口径。
- 图片走 devctr 图床（`POST /api/v1/files` 上传、`/files/<id>` 访问），不再是 KV 值内嵌。

### Added

- 工作空间 = devctr 组：新建 / 重命名 / 删除 / 切换全部直连组接口。
- 条目编辑（title + md 正文），保存时自动从正文提取 `/files/<id>` 作为条目图片。

## [0.2.0] - 2026-12-06

### Added

- **OIDC 统一登录直通**：插件设置页/中间页一个「OIDC 统一登录」按钮——浏览器拉起 go-ah 登录授权，
  回跳后自动换 token，**免手工贴令牌**。服务地址 / issuer / client_id 默认写死
  （`http://47.110.80.47:8910` / `:8082` / `nx-kv-rt`），环境变量可覆盖。
- **rt 服务认 goah access_token**：非 PAT 的 Bearer 令牌走 IdP userinfo 校验（60s 身份缓存），
  插件与 rt 之间不再需要自签令牌；PAT 路径原样保留。
- access_token 过期自动用 refresh_token 续期；续期失败清登录态回到登录按钮。
- 回跳收口页 `assets/oauth-callback.html`（宿主插件静态路由直发）；未选工作空间时自动回落第一个。

### Fixed

- rt 服务：async 化鉴权后 `return promise` 吞掉 HttpError 的老坑（401 变 500），全部改 `return await`。
- 服务地址宽容归一（裸 host:port 自动补 http://，大小写不敏感）。

### Changed

- 插件设置存储 v2（+refresh_token / expires_at）；插件版本号 0.2.0。

## [0.1.0] - 2026-12-05

### Added

- **远程共享任务服务**（`nx-kv-rt serve`）：node:sqlite 零原生依赖存储；共享任务条目（单一主题「共享任务」、按 group 分工作空间、open/done 两态）、图片上传与下载、接入令牌（PAT）管理、自带轻面板（登录 / 查看共享任务 / 切换 group / 录入条目）。
- **OIDC 统一登录**：授权码 + PKCE 对接外部 IdP（go-ah / auth-hub），`--oidc-issuer --oidc-client-id` 或配置文件声明；未配置时回落 dev 本地登录（仅限本机调试）。
- **nx-kv pretask 插件**：`nx-kv plugin add nx-kv-rt` 后，新建页出现「远程共享任务…」入口——中间页按 group 列出远程未领取条目，选中后**先把远程图片下载到本地、再创建真实任务并逐张自动挂为附件**，最后远程条目标记 done（note 写明被哪个队列领走）。顺序刻意是先落本地、再标远程完成。
- **「远程任务」设置页**（插件侧栏自注册）：连接配置（服务地址 + 接入令牌）、登录态与跳转远程面板、共享任务列表（未领取 / 已完成）、切换 group。
- CLI：`nx-kv-rt serve / status / group add|list / token add / entry add`（脚本化共享与无人值守部署）。
