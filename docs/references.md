# CueUp 参考项目与设计取舍

2026-12-14 核对 Mira、Orca 和 T3 Code 的交互 · 对应 v0.3.0-dev.12。其余参考资料于 2026-12-12 核对。

一个实际场景贯穿每轮评估。用户从手机联系某台机器的助手，回到桌前能看见发生了什么。断开工作台后，原对话仍能独立运行。只有拿到执行标识和可验证的证据，才进一步讨论接管或验收。

## Mira 的助手全景与 CueUp 的设备层

[Mira 官方文档](https://mira.pro/docs/bots)介绍了协调者、助手与底层 Agent 的关系。[体验文章](https://mp.weixin.qq.com/s/z5Sq51_EPDLVLwXBfVi-5A)展示了助手列表、全景、对话和引用。CueUp 参考了导航、角色辨识和选择助手的交互。品牌、色板与设备图标继续使用 CueUp 原有组件。

| 取舍 | CueUp 的实现 | 验证场景 |
| --- | --- | --- |
| 保留执行位置 | 本机主网关连接各台设备，每台设备下有一个或多个 Bot。服务单列。 | 同一页放两台运行相同主 Agent 的电脑，展开设备能区分各自的角色和计划。 |
| 分开观察和调用 | 角色可以关联本机已有的项目监测，后端需要单独核实。 | 给观察节点登记一个 Claude Code CLI 角色，确认仍能查看监测，任务候选中没有它。 |
| 让目标能被核对 | 任务框输入 `@` 选择角色。只生成逐项预览，执行仍由管理机确认。 | 在同一台机器选择两个角色，每行都有设备和 Bot 标识，预览不含发送命令。 |
| 保留回执归属 | 凭设备与 Bot 标识匹配回执，未知归属留在设备层。 | 两台机器都有 `main`，各自只显示自己的回执。旧记录不会重复挂到新角色。 |

[角色与任务单](bots.md)和[模型测试](../test/bots.test.mjs)覆盖当前边界。独立 CLI 进程、跨助手引用原始对话及桌面客户端尚未接入。

## 工作模式的取舍

2026-12-14 对照官方文档和公开源码。代码链接固定到所读提交，功能可用性以各项目发布版本和实验选项为准。下表的「已实现」指 CueUp 这一列写出的具体范围。

### 一、切换十项并行工作时，怎样找回刚才的位置

| 操作 | 参考与观察 | CueUp 决定与验收 |
| --- | --- | --- |
| 快速定位 | [Orca 快速跳转](https://orca.dev/docs/model/quick-open)结合最近访问、主机和项目范围，打开时固定最近列表。 | **已实现**。打开查找后候选保持稳定，按设备与标题组合搜索，回车选中。切换任务不改变原有标签顺序。 |
| 在 A、B 间往返 | [Orca 切换多个工作区](https://orca.dev/docs/recipes/jump-worktrees)将跳转、状态提示和完成通知连起来。[最近项代码](https://github.com/stablyai/orca/blob/78034baece28dd04b9e02bb7dd65c6bff73ded7b/src/renderer/src/components/worktree-jump/results/use-worktree-jump-palette-list-entries.ts)区分工作区和会话。 | **已实现**。标签按打开顺序展示，另记最近访问顺序。依次选 A、B、C、B，切回上一项应为 C。 |
| 并排核对 | [Orca 分栏](https://orca.dev/docs/model/tabs-panes-splits)让不同类型的工作面板并排。 | **已实现**。先打开基准任务，进入双栏，再依次查看两项候选。左栏、左右草稿和各自滚动位置应保留。手机用单栏切换。 |
| 从诊断返回 | [Orca 选择与焦点恢复](https://github.com/stablyai/orca/blob/78034baece28dd04b9e02bb7dd65c6bff73ded7b/src/renderer/src/components/worktree-jump/selection/use-worktree-jump-palette-selection-lifecycle.ts)记录跳转前的工作区、标签和焦点。[T3 Code 键盘焦点](https://t3.codes/docs/keyboard-focus)区分可见工作区域。 | **已实现**。从工作模式进入计划或诊断后可点「返回工作模式」。检查活动项、参考项、草稿和滚动位置。完整焦点循环留待后续。 |
| 重开应用 | [Orca 恢复会话](https://orca.dev/docs/model/session-restore)明确区分恢复布局和重新接入仍存活的进程。 | **已实现布局恢复**。可拖放标签、调整横竖双栏、分离窗口。用加密文件跨设备恢复快照和布局，错误口令保留现状。进程与草稿留在原机。 |
| 临时追问 | [T3 Code 侧聊](https://t3.codes/docs/thread-sidebar)在保留主任务的情况下提出旁支问题，可选择带回结果。 | **已实现**。可写旁支笔记、引用其他任务的可见摘要。在新会话讨论，返回主线时只带选定内容，主线接续状态保持不变。 |

### 二、哪些任务现在值得人看

| 操作 | 参考与观察 | CueUp 决定与验收 |
| --- | --- | --- |
| 运行与等待分开 | [T3 Code 线程侧栏](https://t3.codes/docs/thread-sidebar)的 Working 分区和[收件箱实现](https://github.com/pingdotgg/t3code/blob/8513fc2efc3c39017a56b46ac14e6e78b003b13c/packages/client-runtime/src/state/threadInbox.ts#L23-L38)会优先识别需要用户回应的状态。 | **已实现**。运行信号进入执行中。等待回复、需要核实、待验收分别显示。单一会话活动不会创建工作项。 |
| 工作有变化时返回 | [T3 Code 返回顺序与短暂间隔处理](https://github.com/pingdotgg/t3code/blob/8513fc2efc3c39017a56b46ac14e6e78b003b13c/packages/client-runtime/src/state/threadInbox.ts#L83-L204)保留其他工作顺序，避免把连续运行之间的间隔误判成结束。 | **部分采用**。比较前后快照，变化项在同组优先，当前标签保持不动。批量过期单列待刷新，恢复正常读数不逐条提醒。采集频率无法支持逐轮事件判断。 |
| 发现遗漏 | [Orca 动态流](https://orca.dev/docs/activity)集中浏览最近事件，实验中的 Activity Center 把运行中的工作与需要响应的条目分开。 | **已实现**。统一收件箱分别列出未读、需回应和暂缓工作。打开回执清除未读，只有用户明确操作才标记核对。 |
| 固定高频任务 | [T3 Code 置顶与整理](https://t3.codes/docs/thread-sidebar)允许手动组织常用线程。[列表实现](https://github.com/pingdotgg/t3code/blob/8513fc2efc3c39017a56b46ac14e6e78b003b13c/packages/client-runtime/src/state/threadListV2.ts)将展示状态和排序分开。 | **已实现**。按状态查看时置顶只出现一次，换到项目、设备或工作组后仍在所属组内靠前。 |
| 按目标组织 | [T3 Code 线程组](https://t3.codes/docs/thread-sidebar)允许一个目标覆盖多个项目和机器。[Orca 多仓库任务文件夹](https://orca.dev/docs/model/multi-repo-projects)把相关代码空间组合起来。 | **已实现本地工作组**。将不同设备的计划和项目监测放入同组。移出组后原设备、项目及权限全部保留。 |
| 暂缓与重新激活 | [T3 Code 的暂缓、收起和归档](https://t3.codes/docs/thread-sidebar)有不同的唤醒条件和生命周期。 | **已实现**。按本机时间唤醒，观测到新的失败或待验收回复时提前返回。过期读数不能触发新的失败。远端照常执行。 |
| 跨设备提醒 | [Orca 通知与收件箱](https://orca.dev/docs/notifications)可以限定通知来源，点击后定位工作区。 | **部分采用**。同源窗口共享提醒，跨设备用加密文件手动恢复，不发系统推送或 Telegram 消息。 |

### 三、什么时候需要设备端支持

| 场景 | 参考 | CueUp 的实现与验证 |
| --- | --- | --- |
| 并行运行多种实现 | [Orca 并行处理同一任务](https://orca.dev/docs/recipes/parallel-agents) | 同一任务同时交给多个已授权目标。检查各自回执，任一失败仍可查看其他结果。双栏观察不触发执行。 |
| 重新接入正在进行的会话 | [Orca 助手会话](https://orca.dev/docs/model/agents-sessions) | 后台批次可用 `follow` 取回。已回复的会话用 `resume` 继续，验证重复接续、授权撤销和别名变更均被拒绝。 |
| 跨端同步或批量处置 | [T3 Code 线程组操作](https://t3.codes/docs/thread-sidebar) | 仅转移已验证的快照与界面状态。实时服务只按本地任务身份匹配。不会批量执行或授予权限。 |

[操作指南](work-mode.md) · [任务状态和排序](../src/task-model.js) · [工作模式测试](../test/work-mode.test.mjs) · [提醒与恢复测试](../test/organizer.test.mjs) · [会话与并行测试](../src/sessions.rs)

## 总览中的分栏与快速查找

这次比较的是查看和处理一件工作的完整路径。用户从团队全景发现异常，在旁边核实执行位置，打开证据，再回到刚才的角色。设计参考按具体操作记录，方便在 Web 与桌面端使用同一套交互。

| 参考与来源 | CueUp 已采用的部分 | 验证场景 |
| --- | --- | --- |
| Orca 的[分栏布局](https://orca.dev/docs/model/tabs-panes-splits)和[快速跳转](https://orca.dev/docs/model/quick-open) | 宽屏并排显示导航、拓扑和可切换的详情。快速查找可直接打开设备、角色、项目监测、回执及计划。 | 点一个 Bot 再点另一台设备，确认全景始终可操作。查找项目监测，进入详情后返回，原来的选择和缩放仍在。 |
| T3 Code 的[线程组织](https://t3.codes/docs/thread-sidebar)和[键盘焦点](https://t3.codes/docs/keyboard-focus) | 右栏将待处理和执行中分组，失败与延迟优先。查找期间固定候选范围，支持方向键和回车选择。 | 同机有失败、待验收和运行中三条工作时，前两项出现在待处理里。只看到会话更新时，不增加执行中计数。快速连续开关查找框，输入焦点应正常。 |

全景保留固定分栏。工作模式支持拖放和调节两栏。每项任务可从管理机 CLI 手动打开终端、专属浏览器配置、文件和交付目录。Git 工作树和任意跨机器会话接管未接入。分栏、查找和返回操作只使用已有快照，不会创建任务或调用模型。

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
