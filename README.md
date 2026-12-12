# CrewUP

**一个人，也有一支团队。**

一张本地工作台，汇集不同电脑和 AI 助手的工作。你可以从设备看它承担的任务，也可以沿着项目找到执行设备、原始入口和交付依据。

[English](docs/README.en.md) · [快速开始](#快速开始) · [接入设备](#接入设备) · [可选 AI 网关](docs/gateways.md) · [产品路线](docs/product.md) · [MIT](LICENSE)

![CrewUP 演示数据中的项目进展和工作详情](docs/preview.png)

## v0.1.0 可以做什么

- **看设备**。从本机主动检查授权的 macOS、Windows 和 Linux 设备。连接结果、助手进程、端口和命令可用性分开显示。
- **看交付**。从脱敏 JSON 快照导入项目和执行记录。桌面、手机、本机和 Telegram 的任务都可以标注来源。项目未知时保留「待归属」。
- **离线分享**。把一份经审核的快照生成单文件报告。演示版内置虚构记录，不需要账号、云服务、模型或 API Key。

首版只读。实时设备检查通过手动刷新触发。项目记录来自导入或示例，尚未自动订阅助手的执行事件。不会接收 Telegram 消息、代替你操作设备或下发任务。

## 快速开始

**只看演示**，从 [v0.1.0 发布页](https://github.com/smile-xuc/CrewUP/releases/tag/v0.1.0) 下载 `CrewUP-demo.html`，用浏览器打开。也可以从源码构建。

**在本机运行**，需要 Node.js 20 或更新版本，无需安装第三方依赖。请把代码放在只有你能修改的可信目录。

```sh
git clone https://github.com/smile-xuc/CrewUP.git
cd CrewUP
npm test
npm start
```

打开 [http://127.0.0.1:4178/](http://127.0.0.1:4178/)。默认只检查当前电脑。点击「演示数据」可体验跨设备任务。按 Ctrl+C 停止前台服务。

## 接入设备

远程检查需要一台装有 `/usr/bin/ssh` 的 macOS 或 Linux 管理机。请先自行确认普通 SSH 已能非交互登录受信任的目标。CrewUP 不创建账号、不分发密钥、不跳过主机身份检查。

将下列示例按需精简，保存到管理机用户目录下的 `~/.local/share/CrewUP/devices.json`。请用已有 SSH 别名替换示例中的名称，然后重新启动服务。

```json
[
  {"id":"desk","name":"我的电脑","profile":"local"},
  {"id":"research","name":"研究助手","profile":"hermes","alias":"research-mac"},
  {"id":"test","name":"测试电脑","profile":"openclaw","alias":"test-pc"},
  {"id":"build","name":"构建机","profile":"linux","alias":"build-linux"}
]
```

| 检查类型 | 在哪台机器执行 | 能确认的事实 |
| --- | --- | --- |
| local | 当前电脑 | PATH 中能否找到 Codex 命令 |
| hermes | macOS | 用户域的 Hermes Gateway 进程，默认数据库可用时统计近 24 小时新会话数 |
| openclaw | Windows | 默认的本机回环端口 18789 是否在监听 |
| linux | Linux | 能否通过 mise 或 PATH 找到 Codex 命令 |

启动和手动刷新时才检查，读取结果保留在内存。每台机器的检查独立超时。会话数不代表任务数，端口监听也无法证明认证或模型调用成功。只有已授权的设备别名会被使用，单个清单最多 12 项。

## 离线使用

```sh
npm run build
```

打开 `dist/index.html`，点击「导入快照」并选择符合 [示例格式](examples/demo.json) 的 JSON 文件。导入只在当前页面生效。也可以把合成示例生成独立报告。

```sh
node scripts/report.mjs --stdin < examples/demo.json > demo-report.local.html
```

输入上限 512 KiB。报告会嵌入完整输入。真实报告和设备清单请保存在共享目录与代码库之外，展示前先检查每段摘要。详见 [安全边界](SECURITY.md)。

## 一起做

欢迎提交可重复的用例、脱敏样例和新的只读适配器。开始前请阅读 [贡献指南](CONTRIBUTING.md)。
