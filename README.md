# CueUp

**One cue. Your whole crew.**

一声令下，整个团队协同。

CueUp 是一个本地优先的个人多机 AI 工作台。你可以从 Codex 把任务交给一台电脑上的 Hermes 或 OpenClaw，也可以在 Telegram 里单独找它们。回到桌前，打开同一个页面，就能看到哪些机器有新活动、哪些定时任务上次失败、哪些回复还需要核对。

[English](docs/README.en.md) · [快速开始](#快速开始) · [接入设备](#接入设备) · [Codex 派单](docs/dispatch.md) · [观察项目](docs/projects.md) · [可选 AI 网关](docs/gateways.md) · [参考与取舍](docs/references.md) · [产品路线](docs/product.md) · [MIT](LICENSE)

![CueUp 总览，使用虚构的项目、设备和任务](docs/overview.png)

## 当前开发版 · v0.3.0-dev.5

本机服务、设备采集、回执、派单 CLI 和离线报告生成器已迁移到 Rust。网页资源嵌入可执行文件，浏览器继续运行原来的 JavaScript。工作机沿用现有的 SSH 和只读探针，无需安装 Rust。

公开稳定版仍是 [v0.2.0](https://github.com/smile-xuc/CueUp/releases/tag/v0.2.0)。总览、定时任务、简报和带项目的回执需要使用当前源码。

- **[上次失败](http://127.0.0.1:4178/#failures)**。只看仍启用、最近一次运行失败的定时任务。展开状态，查看判断依据、上次和下次时间，再去来源设备核查。
- **[待关注工作](http://127.0.0.1:4178/#attention)**。直接列出需要跟进的任务和项目监测。选中一条可查看原因、核对步骤和设备。待验收的回复可以在此浏览器标记为已核对，也可以撤销。
- **[定时任务](docs/schedules.md)**。按来源、设备和状态筛选 Hermes、OpenClaw、Codex 与指定的 macOS 定时服务，查看频率、上次执行和下次时间。
- **看最近活动**。按设备和入口汇总近 24 小时有更新的会话。筛选 Telegram、定时任务或终端，查看每组最近一条记录的时间和状态。
- **看设备**。检查已授权的 macOS、Windows 和 Linux 设备。连接结果、助手进程、端口和命令可用性分别显示。设备失联时标明过期并从合计中排除。
- **看项目与交付**。用[只读适配器](docs/projects.md)跟踪多台机器上的业务指标。在离线示例中筛选「资料同步」，查看各路更新、调用和失败次数。也可离线打开[合成快照](examples/demo.json)。
- **从 Codex 派单**。管理机 CLI 可把一次任务交给明确授权的 Hermes 或 OpenClaw。回复返回调用端，项目页只显示回执。未能确认项目归属的工作单列。

网页保持只读。一次会话可能跨越多个任务。即使助手报告已完成，也不会自动转成项目验收记录。CueUp 不接收 Bot 消息或接管已有对话。

## 与相关项目的区别

CueUp 面向已经有多台电脑、独立助手和聊天入口的个人。第一次接入可以只让一台设备返回汇总数字，无需迁移会话或交出 Bot 凭据。下表比较设计重点，不能当作完整功能清单。

| 项目 | 我们参考的设计 | CueUp 的选择 |
| --- | --- | --- |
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

远程检查需要一台装有 `/usr/bin/ssh` 的 macOS 或 Linux 管理机。请先自行确认普通 SSH 已能非交互登录受信任的目标。CueUp 不创建账号、不分发密钥、不跳过主机身份检查。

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
| local | 当前电脑 | PATH 中能否找到 Codex 命令 |
| hermes | macOS | 用户域的 Hermes Gateway 进程，默认数据库可用时统计近 24 小时新会话数 |
| openclaw | Windows | 默认的本机回环端口 18789 是否在监听 |
| linux | Linux | 能否通过 mise 或 PATH 找到 Codex 命令 |

### 查看定时任务

在需要观察的 local、hermes 或 openclaw 条目加入 `"schedules":true`，重启后打开[定时任务页](http://127.0.0.1:4178/#schedules)。macOS 额外的个人定时服务单独通过 `launchAgents` 指定。查看[支持范围、工作机依赖与示例配置](docs/schedules.md)。任务名称会显示在私人页面中。采集只读，默认关闭。

### 选择活动范围

`observe` 对 Hermes 和 OpenClaw 可用，默认关闭。上面的两个示例主动开启。旧版清单仍然可用。没有选中的设备继续执行原有检查。

- **Hermes** 使用本机 SQLite 只读查询，按会话的开始、最新消息和结束时间取最近值。长会话昨天建立、今天继续使用，也会被计入。原有「24h 新会话」只看开始时间，两个数字可能不同。
- **OpenClaw** 在 Windows 本机调用 [sessions CLI](https://docs.openclaw.ai/cli/sessions)，覆盖所有已配置助手，最多统计近 24 小时的 100 条结果。超限时显示下限。来源无法识别会归入「其他入口」。
- **刷新** 启动时检查一次，之后可手动刷新或勾选每分钟刷新。自动刷新默认关闭，在页面不可见时暂停。若某台机器读取失败，展示该服务进程上一次的成功记录和采集时间，恢复后用新快照替换。
- **隐私** 活动在设备上汇总。只返回入口类别、条数、最近时间和归一化状态。没有聊天内容、会话标识和工具参数。活动快照只在运行进程与页面内存中使用。单个清单最多 12 台设备。

## 从 Codex 分发任务

项目内置 [CueUp 技能](.agents/skills/cueup/SKILL.md)。让 Codex 先从可信的管理机副本中查看简报，需要新数据时再刷新。可独立检查目标机的命令参数，随后预览带项目名的派单。

```sh
./target/release/cueup brief
./target/release/cueup refresh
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
