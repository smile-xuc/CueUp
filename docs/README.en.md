# CueUp

**One cue. Your whole crew.**

一声令下，整个团队协同。

A local-first workspace for your computers, AI assistants and projects. See what each machine can run and follow a project across devices without replacing your existing assistants.

[中文](../README.md) · [Demo download](https://github.com/smile-xuc/CueUp/releases/tag/v0.2.0) · [MIT license](../LICENSE)

![Recent activity with synthetic sessions and an offline device](activity.png)

## Current development build

The new overview shows device checks, previous project inputs, six four-hour intervals and task receipts. Try `node scripts/cueup.mjs brief` to read cached counts and recent tasks. `check research` looks for supported flags on one machine. Add `--project Weekly` before `--confirm` to group dispatches. Only the local journal receives the project label. Visible pages sync cached data and receipts every five seconds. This does not cause remote polling. See the [Codex skill](../.agents/skills/cueup/SKILL.md). The public download still contains v0.2.0 under the former name CrewUP. Build from source for the current CueUp interface. If only the legacy directory `~/.local/share/CrewUP` exists, CueUp will continue to use it. When both directories exist, CueUp uses its own directory without merging data.

## Try it

Open the standalone demo in a browser or run these commands with Node.js 20 or later. No package installation or AI credentials are required. Tests also need Python 3 with sqlite3.

```sh
git clone https://github.com/smile-xuc/CueUp.git
cd CueUp
npm test
npm start
```

Visit [127.0.0.1:4178](http://127.0.0.1:4178/). The UI is currently in Chinese. Select **演示数据** for fictional examples, **我的设备** for your machines and **刷新设备** for a fresh check.

By default only the local Codex executable is checked. For remote checks, use a trusted, private checkout on macOS or Linux with an existing SSH configuration. Save a device inventory outside the repository at `~/.local/share/CueUp/devices.json` and restart the service.

```json
[
  {"id":"desk","name":"Local","profile":"local"},
  {"id":"lab","name":"Lab","profile":"linux","alias":"lab-linux"},
  {"id":"research","name":"Research","profile":"hermes","alias":"research-mac","observe":true}
]
```

Use only trusted SSH aliases. Remove entries you do not use. The optional profiles check Hermes on macOS (`hermes`), the OpenClaw loopback listener on Windows (`openclaw`), and Codex on Linux (`linux`). A successful check does not imply that an assistant is idle or ready. See [security](../SECURITY.md).

## Scope of v0.2.0

Turn on `observe` per Hermes or OpenClaw device to see **活动** (Activity). It is off by default. CueUp groups sessions updated within 24 hours by machine and channel. Hermes uses local read-only SQLite aggregates. OpenClaw uses the installed sessions CLI, capped at 100 results per machine. The latest signal in a group does not describe all entries. Missing data is marked stale and excluded from current totals.

Checks run on startup and manual refresh. Optional one-minute refresh runs while the tab is visible outside demo mode. In the demo, filter **项目** by **资料同步** to see a [project monitor](projects.md) across two machines. Existing bots stay in control of their conversations.

## Dispatch from Codex

Run `node scripts/cueup.mjs status` for the cached snapshot, `refresh` for a fresh scan, or `plan research` to preview a destination. The dashboard has no dispatch endpoint. To allow a real one-shot request, enable `"dispatch": true` only for a trusted Hermes or OpenClaw device. Then pipe a UTF-8 task to `node scripts/cueup.mjs send research --confirm`. This can incur costs and invoke tools with the remote assistant's existing permissions. Review every request first.

The CLI returns the reply directly. A private append-only journal stores receipt IDs, device IDs, phases and times. After a refresh, the project view shows up to 50 recent receipts from the last 24 hours. A reply requires review. Check the original machine before retrying after a timeout. See [dispatch](dispatch.md) and [security](../SECURITY.md).

## What we borrow

[Paperclip](https://docs.paperclip.ing/reference/adapters/overview/) informs the runtime boundary. [HAPI](https://github.com/tiann/hapi/blob/main/docs/guide/how-it-works.md) informs the separation of devices and control surfaces. [Mission Control](https://github.com/builderz-labs/mission-control) informs how we show failed work. CueUp starts with existing personal agents and on-device aggregation. It leaves the original conversation in control. See the [comparison and design notes](references.md) for seven references and our next tests.

Run `npm run build` and open `dist/index.html` for the offline interface. Choose **导入快照** to load a [snapshot](../examples/demo.json) locally. Reports contain the supplied data. Keep private reports outside the repository.
