# CueUp

**有想法？让团队一起上**

Got an idea? Cue your crew.

CueUp 是一个本地优先的个人多机 AI 工作台。在协作全景中，从本机主网关找到局域网设备，再选择这台设备上的一个或多个 Bot。管理机负责观察、调度与验收，执行工作优先交给局域网里的助手。手机仍可通过 Telegram 单独找它们。

[English](docs/README.en.md) · [快速开始](#快速开始) · [接入设备](#接入设备) · [工作模式](docs/work-mode.md) · [设备与 Bot](docs/bots.md) · [Codex 派单](docs/dispatch.md) · [观察项目](docs/projects.md) · [可选 AI 网关](docs/gateways.md) · [参考与取舍](docs/references.md) · [产品路线](docs/product.md) · [MIT](LICENSE)

![CueUp 协作全景，使用虚构的设备、Bot 和计划](docs/overview.png)

## 当前开发版 · v0.3.0-dev.19

左栏只有两个常用入口。要看有什么需要你处理，点**收件箱**。要查某项工作的进度，点**全部任务**。定时任务、项目进展和设备管理在底部的「更多工具」。也可以直接说「打开定时任务」，或按 `⌘K` / `Ctrl+K` 搜索。

在「全景」打开**留言板**，或在对话里说「谁在帮谁」。点协作关系网的连线，看这两个 Agent 之间的求助、接手和修复依据。你可以退回补测或通过复核。工作模式中的「协作留言」只看当前任务，提问时保留原任务链接。[试用与接入](docs/board.md)

打开「全景」看团队，切到「对话」继续手头的事。左侧会从工作模式的置顶、本页最近对话和设备状态中找出入口。问「今天完成了什么？」时，右侧按成功时间列出计划。接着问「接下来呢？」就换成后续排期。手机点「动态」查看，没内容时自动收起。[试试对话里的工作切换](docs/dialogue.md#让对话带出相关工作)

主控先回应，再把检查交给后台，结果回到原对话。一台设备就能完成整个流程。在实时工作台说「帮我查一下测试机是否在线」，可以在等待期间继续问其他问题。需要助手处理的工作仍须在管理机逐次批准，已关联的任务回执会自动回到发起对话。[单机跟进](docs/dialogue.md#边对话边跟进任务) · [按需多机对照](docs/dispatch.md#多目标和会话)

在「全景」点设备或异常，直接打字或说「它为什么失败了？」。CueUp 根据现有记录回答。接着说「帮我修一下，别动定时任务」，可以核对目标和范围，再把要求带入任务单。手机和平板沿用同一个输入框。听写结果可编辑，发送和批准分开。

[试用对话和语音输入](docs/dialogue.md) · [查看手机界面](docs/dialogue-mobile.jpg) · [配置可选的对话模型](docs/dialogue.md#可选的自由对话)

本机服务、设备采集、回执、派单 CLI 和离线报告生成器已迁移到 Rust。网页资源嵌入可执行文件，浏览器继续运行原来的 JavaScript。工作机沿用现有的 SSH 和只读探针，无需安装 Rust。

公开稳定版仍是 [v0.2.0](https://github.com/smile-xuc/CueUp/releases/tag/v0.2.0)。总览、定时任务、简报和带项目的回执需要使用当前源码。

- **[工作模式](http://127.0.0.1:4178/#tasks)**。按状态、项目、设备或工作组整理队列。可置顶、按访问顺序前进后退、切回上项或并排核对两项工作。从分路诊断返回时保留各自的草稿和滚动位置。[操作演示](docs/work-mode.md) · [交互设计对照](docs/references.md#工作模式的取舍)
- **收件箱**把异常、待验收和未读更新集中在一起。暂缓只改变提醒，新异常或回复会提前唤醒。读过一条消息不会自动验收。
- **[并行派单和接续](docs/dispatch.md#多目标和会话)**。选多个 Bot 做同一项任务，按批次对照各自回执。在管理机 CLI 查看原文，接续原会话或单开旁支。后台取回中断时，可在任务结束后十分钟内用原批次号重试 `follow`。网页始终只做预览。
- **[分栏和恢复](docs/work-mode.md#分栏与跨设备恢复)**。拖放标签并调整分栏，另开窗口查看同一任务。通过加密文件在另一台设备恢复布局和只读快照。
- **[协作全景](http://127.0.0.1:4178/#overview)**。左侧切换设备和角色，中间查看全景，右侧核对待处理和执行中的工作。按 `⌘K` 或 `Ctrl+K` 快速定位项目和计划。点「添加 Bot」分配角色或关联同机监测。用 `@` 选中一个或多个 Bot，生成给 Codex 的任务单，逐项核对后才能执行。[使用指南](docs/bots.md)
- **[项目排查](http://127.0.0.1:4178/#projects)**。打开监测项查看失败分路、时间、耗时、尝试次数与处理建议。只有同一路在失败结束后又有明确成功记录，才会显示「后续已成功」。旧来源缺少明细时只展示已知信息。
- **[执行记录](http://127.0.0.1:4178/#records)**。按时间查看近 24 小时的项目调用、计划结果、任务回执及会话活动。支持按设备和类型筛选，也可以只看失败或中断。记录可能重叠，不能用条数计算完成量。
- **[迁移评估](http://127.0.0.1:4178/#migration)**。核对管理机计划依赖，选择候选工作机并复制交接清单。勾选仅留在当前页面，原计划保持不变。

- **[上次失败](http://127.0.0.1:4178/#failures)**。只看仍启用、最近一次运行失败的定时任务。展开状态，查看判断依据、上次和下次时间，再去来源设备核查。
- **[待关注工作](http://127.0.0.1:4178/#attention)**。直接列出需要跟进的任务和项目监测。选中一条可查看原因、核对步骤和设备。待验收的回复可以在此浏览器标记为已核对，也可以撤销。
- **[定时任务](docs/schedules.md)**。按来源、设备和状态筛选 Hermes、OpenClaw、Codex 与指定的 macOS 定时服务，查看频率、上次执行和下次时间。
- **[Telegram 任务回执](docs/dispatch.md#telegram-任务回执)**。可选的本机 CLI 接收受信任程序提供的消息标识与状态。同一消息重复上报只算一项。可在「执行记录 → 任务回执」筛选 Telegram。默认不接入 Bot，不保存正文，不代发消息。
- **看最近活动**。按设备和入口汇总近 24 小时有更新的会话。筛选 Telegram、定时任务或终端，查看每组最近一条记录的时间和状态。
- **看设备**。检查已授权的 macOS、Windows 和 Linux 设备。连接结果、助手进程、端口和命令可用性分别显示。设备失联时标明过期并从合计中排除。
- **看项目与交付**。用[只读适配器](docs/projects.md)跟踪多台机器上的业务指标。在离线示例中筛选「资料同步」，查看各路更新、调用和失败次数。也可离线打开[合成快照](examples/demo.json)。
- **从 Codex 派单**。管理机 CLI 可把同一任务交给明确授权的 Hermes 和 OpenClaw。回复返回调用端，项目页只显示回执。未能确认项目归属的工作单列。

网页只读远端状态，角色编辑保留在当前浏览器。一次会话可能跨越多个任务。即使助手报告已完成，也不会自动转成项目验收记录。留言板单独保存主动提交的短摘要，不接管已有对话。

## 工作建议

从侧栏的「更多工具」打开「工作建议」，或在新建任务时点「查看依据」。想知道哪台电脑适合补验，先看「设备能力」。只有一台电脑时也可以在「项目与 CI」选择工程文件夹或清单，找出已有检查、可能重复的构建和缺少的验证。文件在本地分析，不执行其中的命令。

- **已有设备**可在私人清单启用 `"capabilities":true`。发现附近设备时只浏览服务广播，通过可信 SSH 连接确认后只读配对。偏好学习和空闲对照默认关闭。
- **同时工作**时，可按宿主设置独占、并发、内存预算和唯一写入者。断线后在协作日志核实原任务。独立直控渠道不自动受这些规则约束。
- **本地模型**需另行授权。工作台比较加载状态、同类评测、延迟与可选成本。没有可信推理服务时停止，绝不自动改派。

[使用与配置](docs/advice.md) · [设计与验收用例](docs/discovery.md) · [参考项目](docs/references.md#从发现设备到推荐工作方式)

## 总调度与工作机

在[调度中心](http://127.0.0.1:4178/#overview)切换到「设备列表」，每行代表一台设备。展开一行可查看运行中的任务、待跟进记录、今日成功的计划名及后续计划。今日按管理机自然日统计，同一计划只计一次。只覆盖当前状态和本次服务运行期间观察到的成功记录，不代表完整历史或交付验收。版本来自各机 CLI 的 `--version`，与常驻进程版本可能不同。成功后 30 分钟内复用，之后随下一次刷新重新检查。

点「调度建议」按主 Agent 筛选工作机。只有候选机已声明推理位置时才显示算力筛选。只读命令 `cueup route` 同时返回候选与建议目标。专用局域网模型走单独的 `cueup advise models` 预览。管理机不接单，不新增定时工作。本机已有计划保持原样，可从建议面板查看并评估迁移。可选的内置日报插件默认关闭。[配置与使用](docs/dispatch.md#选择工作机) · [调度原则及路线](docs/product.md)

## 与相关项目的区别

CueUp 面向已经有多台电脑、独立助手和聊天入口的个人。第一次接入可以只让一台设备返回汇总数字，无需迁移会话或交出 Bot 凭据。下表比较设计重点，不能当作完整功能清单。

| 项目 | 我们参考的设计 | CueUp 的选择 |
| --- | --- | --- |
| [Mira](https://mira.pro/docs/bots) | 在助手全景中辨认角色、选择协作者 | 先按设备组织 Bot，再按设备和角色追溯回执，保留原机授权 |
| [Orca](https://orca.dev/docs/model/tabs-panes-splits) | 并排查看相关工作，减少窗口切换 | 全景右侧查看详情，工作模式中并排核对两项任务 |
| [T3 Code](https://t3.codes/docs/thread-sidebar) | 分开组织需要响应与正在执行的工作 | 区分执行、等回复、待验收和过期，支持跨设备工作组 |
| [Paperclip](https://docs.paperclip.ing/reference/adapters/overview/) | 用适配器连接不同执行环境，解释运行结果 | 复用设备已有 CLI，观察与单次派单分别授权 |
| [HAPI](https://github.com/tiann/hapi/blob/main/docs/guide/how-it-works.md) | 用 Hub 和 Runner 支持多端接续会话 | 单机对话继续由原端控制，工作台只显示来源和时间 |
| [Mission Control](https://github.com/builderz-labs/mission-control) | 集中派单、检查失败、追踪运行成本 | 只留本机回执与聚合指标。收到回复后由人验收 |
| [DeepSeek Harness](https://www.deepseek.com/harness/zh/) | 通过插件组合会话、工具和存储 | 采用小型统一数据结构，保留独立运行时，不依赖 DSH 内核 |
| [Hermes Agent](https://hermesagent.com/docs/user-guide/features/hooks) | 按会话、轮次与工具调用区分事件 | 只读本机数据库，覆盖旧会话的新消息，未结束的会话显示进度未知 |
| [OpenClaw](https://docs.openclaw.ai/gateway/protocol/rpc-session-control) | 会话列表、变更通知与控制权限分开 | 调用已安装客户端的只读列表命令，保留 Gateway 原有监听设置 |
| [RunDiffusion Agents](https://github.com/rundiffusion/RunDiffusion-Agents) | 用声明式配置管理多个运行时 | 只维护个人设备清单和能力开关，沿用现有桌面与登录环境 |

[设计取舍与下一轮验证](docs/references.md) 记录了哪些能力可以复用、哪些还需要真机验证。

## 快速开始

管理机支持 macOS 和 Linux。请在只有自己能修改的可信目录里，用 Rust 1.88 或更新版本和 Cargo 构建。首次构建会按 `Cargo.lock` 下载依赖。运行编译好的服务和 CLI 无需 Node.js 或 Cargo。本机 Codex 计划和 macOS 定时服务由 Rust 读取，管理机无需 Python。

```sh
git clone https://github.com/smile-xuc/CueUp.git
cd CueUp
cargo test --locked
cargo build --release --locked
./target/release/cueup serve
```

打开 [http://127.0.0.1:4178/](http://127.0.0.1:4178/)。默认只检查当前电脑。在线工作台只加载你的设备数据。按 Ctrl+C 停止前台服务。

**离线预览**，构建后运行 `./target/release/cueup build` 并打开 `dist/index.html`。预览只含虚构设备与任务。

**从 Node.js 版升级**，停止旧服务后再启动新版本。清单、回执、SSH 别名和端口沿用原配置。旧命令行入口会通过 Cargo 启动 Rust，频繁调用请直接运行二进制文件。自定义 Node.js 项目读取器需要[迁移到 Rust 启动器](docs/projects.md)。活动采集、派单和计划读取仍分别授权。

## 接入设备

远程电脑检查需要一台装有 `/usr/bin/ssh` 的 macOS 或 Linux 管理机。请先确认普通 SSH 已能非交互登录受信任的目标。CueUp 不创建账号、不分发密钥、不跳过主机身份检查。Home Assistant 使用独立的只读 HTTP 检查。

将下列示例按需精简，保存到管理机用户目录下的 `~/.local/share/CueUp/devices.json`。仅存在旧目录 `~/.local/share/CrewUP/` 时，程序会沿用该目录里的设备清单和派单回执。两个目录都存在时优先使用 CueUp，不合并历史。请用已有 SSH 别名替换示例中的名称，然后重新启动服务。

```json
[
  {"id":"desk","name":"我的电脑","profile":"local"},
  {"id":"research","name":"研究助手","profile":"hermes","alias":"research-mac","observe":true},
  {"id":"test","name":"测试电脑","profile":"openclaw","alias":"test-pc","observe":true},
  {"id":"build","name":"构建机","profile":"linux","alias":"build-linux"}
]
```

| 检查类型 | 在哪台机器执行 | 能确认的事实 |
| --- | --- | --- |
| local | 当前电脑 | PATH 中的 Codex 命令与 CLI 版本 |
| hermes | macOS | 用户域的 Hermes Gateway 进程，CLI 版本及默认数据库可用时的近 24 小时新会话数 |
| openclaw | Windows | CLI 版本与本机回环端口 18789 监听状态 |
| linux | Linux | 通过 mise 或 PATH 查找 Codex CLI 及版本 |
| homeassistant | 管理机 | 能否直接读取 Home Assistant 的 Web 应用清单 |

### 接入 Home Assistant

在私人清单中增加一条 `{"id":"home","name":"智能家居","profile":"homeassistant","address":"10.0.0.42"}`，将示例地址换成你已核实的局域网 IPv4。重启后在「设备」查看结果。若地址变化，先核对实例，再更新清单。

当前只支持私网 IPv4 上的 HTTP 8123。每次检查仅请求 `/manifest.json`，不跟随重定向，不携带凭据。返回 200 且清单中的名称和短名称均为 Home Assistant 时显示「网页可达」。临时网络错误会在 4 秒内重试一次。无法确认时，设备详情会显示原因和本次运行期间的上次成功时间。连接地址留在管理机。该类型不接受 SSH 别名、活动采集、定时任务或派单配置，也不读取实体或执行家居控制。

### 查看定时任务

在需要观察的 local、hermes 或 openclaw 条目加入 `"schedules":true`，重启后打开[定时任务页](http://127.0.0.1:4178/#schedules)。macOS 额外的个人定时服务单独通过 `launchAgents` 指定。查看[支持范围、工作机依赖与示例配置](docs/schedules.md)。任务名称会显示在私人页面中。采集只读，默认关闭。

### 选择活动范围

`observe` 对 Hermes 和 OpenClaw 可用，默认关闭。上面的两个示例主动开启。旧版清单仍然可用。没有选中的设备继续执行原有检查。

- **Hermes** 使用本机 SQLite 只读查询，按会话的开始、最新消息和结束时间取最近值。长会话昨天建立、今天继续使用，也会被计入。原有「24h 新会话」只看开始时间，两个数字可能不同。
- **OpenClaw** 在 Windows 本机调用 [sessions CLI](https://docs.openclaw.ai/cli/sessions)，覆盖所有已配置助手，最多统计近 24 小时的 100 条结果。超限时显示下限。来源无法识别会归入「其他入口」。
- **刷新** 启动时检查一次，之后可手动刷新或勾选每分钟刷新。自动刷新默认关闭，在页面不可见时暂停。点击「刷新全部」，各台设备的连接结果会陆续显示，活动、定时任务和项目在后台分别更新。连接检查结束后即可再次刷新，仍在运行的采集会复用已有请求。设备和定时任务里的「刷新这台设备」只检查对应设备。项目详情中的「只刷新监测」仅重读对应设备的项目指标，不触发其他检查。每台设备单独计算 5 分钟有效期。连接失败会标明原因，读取失败的活动和计划会保留上次记录并标为过期。命令行的 `cueup refresh` 仍会等待完整结果。
- **隐私** 活动在设备上汇总。只返回入口类别、条数、最近时间和归一化状态。执行记录最多保留每台设备最近 64 组按分钟、入口和状态归类的会话更新。没有聊天内容、会话标识和工具参数。活动快照默认在进程与页面内存中使用，手动导出报告或加密工作区时会一并包含。单个清单最多 12 台设备。

## 从 Codex 分发任务

项目内置 [CueUp 技能](.agents/skills/cueup/SKILL.md)。让 Codex 先从可信的管理机副本中查看简报，需要新数据时再刷新。可独立检查目标机的命令参数，随后预览带项目名的派单。

```sh
./target/release/cueup brief
./target/release/cueup refresh
./target/release/cueup route --runtime hermes
./target/release/cueup check research
./target/release/cueup plan research --project 周报
```

以上命令不调用模型。派单默认关闭。确需执行时，在对应设备上配置 `"dispatch": true`，并在单次调用中明确确认。任务通过标准输入送达目标机，助手仍使用原有工具和权限。网页可见时每 5 秒同步本机缓存和回执，无需额外 SSH 检查。派单可能产生模型费用，超时请先核对原机。

[调用 Hermes 与 OpenClaw 的完整示例](docs/dispatch.md) · [接入已有项目](docs/projects.md) · [采集与派单边界](SECURITY.md)

## 离线使用

```sh
./target/release/cueup build
```

打开 `dist/index.html`，点击「导入快照」并选择符合 [示例格式](examples/demo.json) 的 JSON 文件。导入只在当前页面生效。也可以把合成示例生成独立报告。

```sh
./target/release/cueup report --stdin < examples/demo.json > demo-report.local.html
```

输入上限 512 KiB。报告会嵌入完整输入。真实报告和设备清单请保存在共享目录与代码库之外，展示前先检查每段摘要。详见 [安全边界](SECURITY.md)。

## 一起做

欢迎提交可重复的用例、脱敏样例和新的只读适配器。开始前请阅读 [贡献指南](CONTRIBUTING.md)。
