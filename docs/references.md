# CueUp 参考项目与设计取舍

2026-12-12 核对 · 对应 v0.2.0

一个实际场景贯穿每轮评估。用户从手机联系某台机器的助手，回到桌前能看见发生了什么。断开工作台后，原对话仍能独立运行。只有拿到执行标识和可验证的证据，才进一步讨论接管或验收。

## 这一版用了哪些思路

| 设计问题 | 参考 | 在 CueUp 怎么验证 |
| --- | --- | --- |
| 不同助手怎样共用一页 | [Paperclip 适配器](https://docs.paperclip.ing/reference/adapters/overview/) 把启动、会话和结果解释交给具体集成。[DeepSeek Harness](https://www.deepseek.com/harness/zh/) 通过插件提供能力。 | [Rust 采集器](../src/collect.rs) 按设备类型选择固定检查，[数据模型](../src/model.rs) 只接受统一字段。命令存在不等于助手可用。 |
| 能看见是否就能控制 | [HAPI 的 Hub 和 Runner](https://github.com/tiann/hapi/blob/main/docs/guide/how-it-works.md) 分开组织客户端与执行端。[OpenClaw 会话协议](https://docs.openclaw.ai/gateway/protocol/rpc-session-control) 区分会话列表、订阅和控制。 | 原 Bot 保持唯一收件入口。用 [OpenClaw 的只读 CLI](https://docs.openclaw.ai/cli/sessions) 观察活动，页面不接收聊天标识、Bot 凭据或任意命令。 |
| 如何避免误报完成 | [Hermes 事件](https://hermesagent.com/docs/user-guide/features/hooks) 区分每轮开始与结束。[Mission Control](https://github.com/builderz-labs/mission-control) 提供运行复盘与失败检查。 | 时间窗口覆盖已有会话的新消息。最近一条的状态单独呈现，组内其余记录不继承该状态。已结束、已完成和已验收分开建模。 |
| 如何逐步引入更多机器 | [RunDiffusion Agents](https://github.com/rundiffusion/RunDiffusion-Agents) 使用声明式配置管理租户和能力。 | 每台设备可以单独开启活动汇总。未选择的设备仍沿用原来的检查范围。公开演示不需要创建真实清单。 |

这些是设计参考。没有把上游仓库作为运行依赖，也没有要求用户迁移已有助手。实现与边界可通过 [原生测试](../src/tests.rs)、[活动测试](../test/activity.test.mjs) 和[派单与项目测试](../test/coordination.test.mjs) 复核。

同样的权限划分也用于执行。管理机的 CLI 调用 [Hermes 单轮模式](https://hermesagent.com/docs/reference/cli-commands) 和 [OpenClaw 独立会话](https://docs.openclaw.ai/cli/agent)，项目页只读回执。具体版本参数以目标机帮助为准。若助手返回格式无法识别，记录保持待核实。

## 下一轮值得做的实验

1. **区分同一会话里的不同任务**。以 Hermes 轮次事件和 OpenClaw 的会话变更为候选，给原生运行生成设备端匿名关联标识。在同一会话连发两条任务，检查短任务结束、重复通知和断线重连。实际接入前逐项确认版本和授权。
2. **只在有依据时关联项目**。优先使用显式项目标记，允许用户只给单次运行归类。用同名目录、一个对话跨两个项目和私人会话三种情况测试。保留待归属选项。
3. **决定是否接管**。先把某个实际运行和原渠道的权限绑定，再测试一次性移交、旧操作失效和超时。无法确认运行身份时只允许观察。

## 如何继续跟踪

按上游正式文档、发布记录和可复现行为记录变化。每个候选改进都要给出用户场景、出处和版本、与当前实现的差异、权限变化、最小测试及是否采用。只在能力经过验证后更新 README。单纯的版本升级、热度变化和没有使用场景的功能暂不纳入。
