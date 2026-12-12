# 在项目页观察已有任务

假设两台机器分别做网页抓取和订阅源同步。你只想知道有几路更新，最后一次输入和处理是什么时间，近期有多少次失败。无需把网页内容、日志或助手对话集中起来。

打开演示，选择「项目」→「资料同步」。两个来源都在一个项目下。点开任意一行核对输入时间与处理结束时间。某一路延迟时，其余来源仍然独立更新。

## 接入自己的数据

在可信私人副本根目录创建 `monitor.local.mjs`。下面的例子从管理机用户目录读取聚合数字。先启动已有的采集程序，让它把 JSON 更新到 `~/.local/share/CrewUP/feed.json`。设备 ID 应与私人清单一致。关闭普通前台服务后运行 `node monitor.local.mjs`，打开 [项目页](http://127.0.0.1:4178/#projects)。

```js
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createDesk } from './scripts/serve.mjs'
import { collect, loadDevices } from './src/collect.mjs'
import { withProjects } from './src/projects.mjs'
import { withReceipts } from './src/receipts.mjs'

const rows = await loadDevices()
const definitions = [{
  id: 'feed', project: '资料同步', title: '订阅源同步', device: 'research',
  evidence: '输入为上游更新时间，结束为解析程序返回时间。',
  read: async () => JSON.parse(await readFile(join(homedir(), '.local/share/CrewUP/feed.json'), 'utf8'))
}]
const server = await createDesk(async () =>
  withProjects(await collect(rows), definitions), withReceipts)
server.listen(4178, '127.0.0.1')
```

把 `withReceipts` 作为第二个参数单独传入，以便查询本机回执时无需重新采集设备。每个数据来源各配置一项。名称、项目和设备来自本机定义，`read` 只提供如下数字和 UTC 时间。示例使用固定时间，会显示过期。真实接入时请使用实际观测时间。没有输入或结束记录时，对应时间填 `null`。

```json
{
  "asOf": "2026-12-12T01:30:00Z",
  "windowMinutes": 30,
  "fresh": 1,
  "total": 2,
  "lastInputAt": "2026-12-12T01:23:00Z",
  "lastFinishedAt": "2026-12-12T01:24:00Z",
  "calls24h": 12,
  "failed24h": 1
}
```

`fresh` 是 `total` 路输入中最近 `windowMinutes` 分钟有更新的路数。`lastInputAt` 取各路输入最新值。`lastFinishedAt` 可包含失败的结束时间。`calls24h` 和 `failed24h` 按近一天开始的调用计算，同一来源的统计口径要保持一致。每个项目应选择互不重叠的来源。

无法读取或校验失败时，当前进程只保留该来源的上次有效结果，标注过期。采集时间早于本次检查五分钟以上也会标注过期。过期读数不计入本次项目汇总。服务没有后台定时器，界面以最近一次检查为准。

## 可选的分时图

在指标对象中加入 `buckets` 数组，每项形如 `{"calls":2,"failed":0}`。按时间从早到晚提供六组，每组四小时，最后一组结束于 `asOf`。失败数是调用数的子集。各组的两项合计须分别等于 `calls24h` 和 `failed24h`。上游只提供全天总数时，省略该字段，界面不补造趋势。参考[演示数据](../examples/demo.json)。

## 资源与权限

只在来源机器上做只读统计。每次检查最多查询一次同一数据源。把超时、输出上限、只读权限和列白名单写进私人读取程序。避免从日志抽取自由文本，不执行交易、抓取、同步等业务操作。采集器属于本机可信代码，网页和导入文件都不能选择脚本。示例文件按用户私有权限保存。默认服务不会自动加载自定义模块。
