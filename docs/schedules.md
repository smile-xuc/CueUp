# CueUp · 定时任务

「定时任务」显示计划本身，包括暂停和已完成的单次任务。「活动」按会话统计过去 24 小时的更新。「项目」展示派单回执和单独接入的业务指标。一个计划可以产生多次会话，也可能没有会话，三个视图的数量无需相等。

![按来源、设备、状态和任务名筛选虚构计划](schedules.png)

## 选择来源

在管理机的私人设备清单里，给需要观察的条目添加 `"schedules":true`，然后重启 CueUp。这个开关与活动采集、派单授权相互独立，默认关闭。以下内容仅供参考。

```json
[
  {"id":"desk","name":"创作主机","profile":"local","schedules":true},
  {"id":"research","name":"资料助手","profile":"hermes","alias":"research-mac","schedules":true,
   "launchAgents":{"org.example.index":"素材索引"}},
  {"id":"test","name":"测试机","profile":"openclaw","alias":"test-pc","schedules":true}
]
```

| 来源 | 读取范围 | 运行条件 |
| --- | --- | --- |
| Codex | 当前管理机的 `$CODEX_HOME/automations/*/automation.toml`，默认使用 `~/.codex` | 由 Rust 在管理机本地解析，无需 Python |
| Hermes | 对应用户的 `~/.hermes/cron/jobs.json` | macOS，`python3` 3.9 或更新版本 |
| OpenClaw | 在 Windows 上运行 `openclaw.cmd cron list --all --json` | Windows，`python` 3.9 或更新版本，CLI 返回完整 JSON 列表 |
| macOS 定时服务 | `~/Library/LaunchAgents` 中明确列出的服务及其加载状态 | 单独配置 `launchAgents`。local 使用 Rust 与系统 launchctl，hermes 工作机使用 `python3` 3.9 或更新版本 |

`launchAgents` 的键是已有服务的 Label，值是你选择的显示名称。工作机只返回匹配项的摘要。未确认服务加载时显示「待核实」。这里没有列出操作系统的全部计划，也不采集其他账号、Linux 系统计时器或 Windows 任务计划程序。

## 如何读这张表

- 来源按钮显示各来源的最新记录数。可以叠加任务名、设备、状态筛选，或按下次运行、最近执行和上次失败排序。
- 上次失败只汇总仍启用且上次结果为失败的计划。结果未知时仅显示启用状态。读取计划不会运行、重试、暂停或修改任务。
- 频率沿用来源的时钟规则，具体执行时间换成浏览器当地时间。Codex 仅对可识别的每日和每周规则按管理机当地时间给出预计值。遇到夏令时切换产生的重复或缺失时刻时，保留未知。未提供的时间显示为「—」。未来时间不保证一定执行。
- 一台设备上的一种定时服务算一个采集来源。读取失败时保留当前进程最后一次可用记录并标为过期。超过五分钟的记录退出当前统计，仍可在清单查看。重新成功读取空列表时，旧任务随之清空。
- 任务名可能包含业务信息。工作机过滤明显敏感的名称，真实清单、页面和导出报告仍需保密。不要把它们放进仓库。读取器不把任务正文、执行命令、原始错误、会话标识或投递地址传给网页。
