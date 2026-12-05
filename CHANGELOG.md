# Changelog

本仓库遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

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
