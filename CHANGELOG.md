# CueUp 更新记录

## v0.3.0-dev.5 · 未发布

- 总览的「上次失败」直接打开筛选后的定时任务，可展开判断依据，查看核查建议、复制摘要和刷新状态。
- 「待关注工作」只列需跟进的任务和项目监测，区分数据过期与业务异常。可以在浏览器中核对回复并撤销标记，保留原始回执。

## v0.3.0-dev.4 · 未发布

- 使用 Rust 读取管理机上的 Codex 自动化和指定 macOS 定时服务，运行时无需在管理机安装 Python。
- 远端计划探针继续在工作机过滤数据。仅发送工作机使用的逻辑，减少 SSH 传输和重复解析。

## v0.3.0-dev.3 · 未发布

- 管理机服务、采集、派单、回执、简报和离线报告迁移到 Rust，保留现有 HTML、JavaScript 和工作机只读探针。
- 沿用清单、回执和本机 API。旧命令通过 Cargo 启动原生程序，自定义项目读取器需迁至 [Rust 启动器](examples/monitor.rs)。
- 新增原生测试，覆盖并发刷新、快照校验、权限、断线恢复和失败回退。

## v0.3.0-dev.2 · 未发布

- 增加跨设备定时任务清单、来源筛选、时间排序与失败提示。主页分开显示工作计划、项目监测和回执。
- 工作台只加载当前设备数据。合成数据仅用于离线预览和测试。
- 历史项目标签和旧快照统一显示 CueUp，保留原始日志。

## v0.3.0-dev.1

- CrewUP 更名为 CueUp。新入口为 `node scripts/cueup.mjs`，兼容旧命令和已有设备配置。

- 新增工作总览、近 24 小时分时统计和按项目归类的任务回执。
- 浏览器同步本机回执与缓存无需触发远端采集。
- 新增 Codex 项目技能、简报及单机命令参数检查。

## [v0.2.0](docs/v0.2.0.md) · 2026-12-12

- 按设备启用近 24 小时活动汇总，支持 macOS Hermes 和 Windows OpenClaw。
- 新增 CLI 状态读取、目标预览、可选单次派单与本机回执，网页保持只读。
- 增加定时项目读数、延迟与失败统计，以及多设备同步示例。
- 新增入口筛选、失联过期提示、恢复替换与可选每分钟刷新。保持 v0.1 设备清单和离线报告兼容。
- 新增参考项目对照、数据边界说明及活动测试。

## v0.1.0 · 2026-12-12

第一个公开版本提供设备检查和跨设备项目快照。

- 本机服务可以检查 macOS 上的 Hermes、Windows 上的 OpenClaw 监听状态和 Linux 上的 Codex 命令。
- 离线报告可以按项目查看来源、工作状态和验收依据，支持导入脱敏 JSON。
- 提供内置模拟数据、桌面及手机宽度布局、中英文说明和可选网关配置参考。

该版本不执行任务分发，也不会自动接收真实助手的对话或项目事件。

The first release includes a loopback-only device dashboard and a standalone offline viewer for project snapshots. Download `CrewUP-demo.html` and open it locally to explore synthetic data. No credentials or model calls are needed.
