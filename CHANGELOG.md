# Changelog

本仓库遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.0] - 2026-12-05

### Added

- **远程共享任务服务**（`nx-kv-rt serve`）：node:sqlite 零原生依赖存储；共享任务条目（单一主题「共享任务」、按 group 分工作空间、open/done 两态）、图片上传与下载、接入令牌（PAT）管理、自带轻面板（登录 / 查看共享任务 / 切换 group / 录入条目）。
- **OIDC 统一登录**：授权码 + PKCE 对接外部 IdP（go-ah / auth-hub），`--oidc-issuer --oidc-client-id` 或配置文件声明；未配置时回落 dev 本地登录（仅限本机调试）。
- **nx-kv pretask 插件**：`nx-kv plugin add nx-kv-rt` 后，新建页出现「远程共享任务…」入口——中间页按 group 列出远程未领取条目，选中后**先把远程图片下载到本地、再创建真实任务并逐张自动挂为附件**，最后远程条目标记 done（note 写明被哪个队列领走）。顺序刻意是先落本地、再标远程完成。
- **「远程任务」设置页**（插件侧栏自注册）：连接配置（服务地址 + 接入令牌）、登录态与跳转远程面板、共享任务列表（未领取 / 已完成）、切换 group。
- CLI：`nx-kv-rt serve / status / group add|list / token add / entry add`（脚本化共享与无人值守部署）。
