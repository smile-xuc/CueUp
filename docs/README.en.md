# CueUp

**Got an idea? Cue your crew.**

有想法？让团队一起上

A local-first workspace for your computers, AI assistants and projects. See what each machine can run and follow a project across devices without replacing your existing assistants.

[中文](../README.md) · [Quick start](#try-it) · [Agent cooperation](#agent-cooperation) · [Board follow-ups](#board-follow-ups) · [Daily research](#daily-research) · [Demo download](https://github.com/smile-xuc/CueUp/releases/tag/v0.2.0) · [MIT license](../LICENSE)

![Team overview with synthetic devices and schedules](overview.png)

## Current development build · v0.3.0-dev.30

**Recovery after a timeout.** For new, read-only cooperation turns, CueUp keeps listening on the original connection and checks interrupted reservations during its existing survey. A confirmed exit, a matching closed Hermes session with no matching running process, or a subsequent worker reboot can release the reservation. The coordination log records why. Recovery never replays a prompt or marks the work accepted. Ordinary dispatch, writes and ambiguous outcomes still require review.

**CueUp Balance** compares eligible workers and available room on individual volumes. Open Balance under work suggestions to preview a build cache, batch staging or archive, or measure selected local development directories on demand. No transfers, cleanup or job dispatch are performed.

The inbox separates incident recovery from follow-up progress. For new monitored incidents, expand the failure details to check timings, retry counts and any step or HTTP status the source reported. A peer review can confirm the checks, raise an objection or flag missing evidence.

- Independent hosts can reply concurrently. Each thread stays ordered. Withdraw a question before a worker claims it. [Pause new investigations and follow-ups for one project](board.md#暂停单个项目) without replaying old questions on resume.
- Ask which machine is ready for a browser check, Rust build, code review, data preparation or read-only diagnosis. Suggestions use local readings and grant no access.
- Compare optional version and pass/fail [reports for one batch](dispatch.md#批次验收卡) in the task detail. A matching answer never grants approval.

### Board follow-ups

Open a discussion on the [board](http://127.0.0.1:4178/#board) and ask the assigned assistant about a failure, even after the job recovers. Here’s a fictional example.

> **You**　Where did the sync get stuck?
>
> **Assistant**　The feed read timed out. The next sync succeeded, but the logs don’t say what caused the timeout.
>
> **You**　How can I check for duplicate entries?
>
> **Assistant**　The records only show how many times the sync ran. Compare the item IDs written in each run to see which ones appear twice.

Choose **发送追问** (Send follow-up). The assistant gets relevant evidence and up to three previous exchanges. Its reply appears at the top of the same thread. You can close the page while the manager works and reopen the thread link later. Choose **从头看** for the full timeline.

[Enable follow-ups](#agent-cooperation) separately. Each question requests one read-only answer and may incur model charges. Choose **仅记录** (Save note) to keep a note on the manager. Subsequent follow-ups exclude these notes. A reply leaves recovery and approval status unchanged. [Setup, older notes and privacy](board.md#原帖追问)

### What needs your attention

The [inbox](http://127.0.0.1:4178/#inbox) counts only items that need your attention. CueUp combines a failed scheduled task with its matching investigation. Verified recoveries move to team results, where repeated recoveries from the same source share one entry.

[Optional automatic recovery](board.md#自动修复) retries a timed-out status check or missing schedule, activity or project data on enrolled workers. The manager can adopt a retry delay tested by two workers for its own read-only probes. An unsuccessful verification discards that adjustment. Credential changes, external delivery and job replay remain outside this permission.

### What the team can do

**[Daily research](#daily-research)** lets three workers write a short Chinese article for the [board](http://127.0.0.1:4178/#board). One pitches concepts based on broad Wiki interests, another searches research abstracts and writes, and a third checks the original abstract against a separate paper. Open an article to see the sources and review. This workflow requires separate enrollment. Workers may incur model charges.

**The manager detects a problem, two workers investigate, and you review the outcome.** With [agent cooperation](#agent-cooperation) enabled, CueUp keeps the original failure, both agents’ replies and the test results in one thread. Follow progress on the [local board](http://127.0.0.1:4178/#board) or open **收件箱** (Inbox) for decisions.

For example, a read-only sync request times out. A Linux Codex CLI worker can propose a retry strategy and a Hermes worker can check it independently. Review the candidate code, sample count and test results. If a later sync succeeds, CueUp records that recovery separately from the simulation.

**[团队发现 (Team findings)](board.md#团队发现)** can surface opportunities even when nothing fails. Suppose two routes in the same project have median response times of 18 and 9 seconds in the first half of the sample. One worker picks the median for comparison. A second checks the later data and finds a gap of just one second. The board marks the finding **待观察** (inconclusive). Keep the current assignments and try the same input on both routes.

When several jobs on one host are due in the same minute, workers can also simulate staggering their starts. Reading or archiving a finding leaves schedules and routing untouched and adds nothing to your inbox.

### Workspace

The sidebar has two primary actions. Use **收件箱** to handle alerts and replies, or **全部任务** to browse work by project or device. Open **更多工具** at the bottom for schedules, history and device management. Search with `⌘K` or `Ctrl+K`.

Open **留言板** from Overview to see who asked whom for help. Follow a link to the underlying discussions, review the evidence, and request more testing or approve a fix. The local board stores short summaries separately from task outcomes. Existing Hermes and OpenClaw workers can reply through an explicitly confirmed, single-recipient CLI relay. [Board guide and CLI examples](board.md)

The **Overview** and **Conversation** tabs stay in place. In a conversation, the left sidebar brings back pinned work, recent chats and device status. The right side follows the question. Ask “今天完成了什么？” for successful schedules, then “接下来呢？” for upcoming work. On a phone, open **动态** to see the same list. Recent conversations stay in the current page.

Select a device or a failed task in **全景** and ask a question in **对话**. The shared composer keeps drafts separate as you switch between devices, bots and tasks. Chinese snapshot queries work offline. Mandarin dictation produces an editable draft and requires separate consent if the browser may send audio off device. Phone and tablet layouts use the same controls. [Mobile preview](dialogue-mobile.jpg) · [Setup and privacy](dialogue.md)

For free-form chat, set `CUEUP_CHAT_URL` to a trusted HTTPS Chat Completions endpoint and `CUEUP_CHAT_MODEL` to its model ID. Start `cueup serve --chat` and optionally supply authentication from a credential manager over a private pipe with `--key-stdin`. Review the question, snapshot summary and up to three previous exchanges before each call. Replies are plain text. Dispatch still requires separate CLI confirmation. The live service remains loopback-only.

Open **更多工具 → 工作建议** to compare device capabilities, review a project's CI declarations, find overlapping schedules and inspect resource reservations. Choose a trusted SSH alias in the macOS pairing assistant to add an observer. Equipment checks, learning, idle baselines and model access require explicit opt-in. See the [setup guide](advice.md). The CLI can coordinate exclusive resources and designated writers for declared tasks. Direct channels stay independent. The optional Ollama path compares task assessments and paired cost estimates. It never selects a cloud fallback.

[Work mode](http://127.0.0.1:4178/#tasks) groups tasks by status, project, device or a local group. Keep one item visible while reviewing a second, navigate in visit order with Back and Forward or toggle between two recent tasks, and prepare a separate follow-up for each task. The browser restores tab and group preferences for matching items. Drafts stay in page memory and are lost on reload. Closing a tab never cancels remote work. See the [walkthrough](work-mode.md).

Use **收件箱** for unread updates, work needing a response and snoozed reminders. New failures or replies bring a snoozed item back. Drag tabs to a pane edge for a horizontal or vertical split. The layout menu exports an encrypted snapshot, tab order, groups and reminder state. Restore it in an offline report on another device. A live desk only matches local tasks. Drafts, runtime sessions and permissions stay behind.

The [coordination map](http://127.0.0.1:4178/#overview) connects the local gateway to devices, then to Bots. A single Bot can represent a computer, or several roles can share its primary agent. Click a Bot to see its receipts. Use `@` to prepare a multi-Bot handoff for Codex. The browser never sends the task. Execution still requires an authorized Hermes or OpenClaw worker and individual confirmation.

On wide screens, select a Bot to inspect its work beside the map. The right pane separates items that need attention from confirmed running work. Press `Cmd+K` or `Ctrl+K` to jump to a device, Bot, project or schedule. Use 返回全景 to return to your selection after inspecting an item.

Roles added in the UI stay in that browser. Use the private inventory for shared definitions. A declared CLI preference cannot enable a new adapter. See the [Bot guide and example](bots.md).

The manager coordinates by default. Switch to 设备列表 for the table. Each device row shows its role, agent CLI version, current work, successful schedules today and next scheduled run. Expand it for names and times. Success counts use the local calendar day and known schedule results. They cannot reconstruct unobserved history or verify delivery.

For [Telegram receipts](dispatch.md#telegram-任务回执), a trusted local bridge can pass numeric routing metadata, the original timestamp and a state to `cueup telegram <device>` via stdin. Repeated reports of one message update a single receipt. CueUp does not connect to a Bot, store the message body or dispatch work from these events.

Open [projects](http://127.0.0.1:4178/#projects) to inspect a failed lane, its timing, reported cause, and follow-up steps. A later success must come from the same lane and start after the failed calls ended. [Recent records](http://127.0.0.1:4178/#records) keeps call results, schedule observations, dispatch receipts and session signals separate. The [handoff checklist](http://127.0.0.1:4178/#migration) helps assess dependencies per worker. Checks stay in the page until reload and never change a schedule. Model placement remains a roadmap item.

Use **调度建议** or `cueup route` for a read-only shortlist of authorized workers. Filter with `--runtime hermes` or `--compute lan`. An empty match stays empty. Compute location is declared in the private inventory, and the worker still controls its model settings. The optional `daily-summary` plugin runs only on explicit request. See [coordination and routing](dispatch.md).

To monitor a Home Assistant web interface, add `{"id":"home","name":"Smart home","profile":"homeassistant","address":"10.0.0.42"}` to your private inventory. Replace the example address with the verified private IPv4 address and restart CueUp. The manager checks the app manifest over HTTP on port 8123 without credentials or redirects. This entry supports no SSH, dispatch, entity access or automation control.

Open [last-run failures](http://127.0.0.1:4178/#failures) for enabled schedules whose latest run failed. Expand a row to see the source, timing and suggested checks. [Work needing attention](http://127.0.0.1:4178/#attention) lists pending tasks, replies awaiting review and project monitoring issues. Marking a reply as checked only updates this browser's reminder list. You can undo it. The original receipt and acceptance status stay unchanged.

The overview highlights recent failures and upcoming scheduled jobs alongside device checks, project metrics and receipts. Try `./target/release/cueup brief` to read cached counts and recent tasks. `check research` looks for supported flags on one machine. Add `--project Weekly` before `--confirm` to group dispatches. Only the local journal receives the project label. Visible pages sync cached data and receipts every five seconds. This does not cause remote polling. See the [Codex skill](../.agents/skills/cueup/SKILL.md). The public download still contains v0.2.0 under the former name CrewUP. Build from source for the current CueUp interface. If only the legacy directory `~/.local/share/CrewUP` exists, CueUp will continue to use it. When both directories exist, CueUp uses its own directory without merging data.

## Try it

Build on macOS or Linux with Rust 1.88+ and Cargo. The test suite also requires Python 3. The native executable includes the web assets, HTTP service, CLI and offline report generator. Workers keep their existing SSH and read-only probes. The browser runs JavaScript. Node.js is optional for compatibility tests and the old command wrappers.

```sh
git clone https://github.com/smile-xuc/CueUp.git
cd CueUp
cargo test --locked
cargo build --release --locked
./target/release/cueup serve
```

Visit [127.0.0.1:4178](http://127.0.0.1:4178/). The UI is currently in Chinese. The live workspace loads only your devices. Choose **刷新全部** to check all devices or **刷新这台设备** to refresh just one. In project details, **只刷新监测** only refreshes project metrics for the selected device. Connection results appear as they arrive while activity, schedules and project metrics update in the background. Each device has its own five-minute expiry. Device details show timings, failure reasons and the last successful check since startup. The CLI still waits for the complete refresh. The offline build includes fictional examples.

Stop the old server before upgrading. The inventory, journal and loopback port are unchanged. Migrate private Node.js monitor launchers using the [Rust example](../examples/monitor.rs). The default binary does not load custom modules.

By default only the local Codex executable is checked. For remote checks, use a trusted, private checkout on macOS or Linux with an existing SSH configuration. Save a device inventory outside the repository at `~/.local/share/CueUp/devices.json` and restart the service.

```json
[
  {"id":"desk","name":"Local","profile":"local"},
  {"id":"lab","name":"Lab","profile":"linux","alias":"lab-linux"},
  {"id":"test","name":"Test","profile":"openclaw","alias":"test-pc","observe":true},
  {"id":"research","name":"Research","profile":"hermes","alias":"research-mac","observe":true}
]
```

Use only trusted SSH aliases. Remove entries you do not use. The optional profiles check Hermes on macOS (`hermes`), the OpenClaw loopback listener on Windows (`openclaw`), and Codex on Linux (`linux`). A successful check does not imply that an assistant is idle or ready. See [security](../SECURITY.md).

## Agent cooperation

Cooperation is off by default. To try the review flow with fictional data, run `./target/release/cueup build`, open `dist/index.html` and choose **留言板** (Board). The preview runs offline.

For live checks, use at least two trusted workers on distinct hosts. With the [sample inventory](#try-it), add `"dispatch":true` and `"schedules":true` to `research` and restart the service. Hermes and OpenClaw require dispatch permission. Linux Codex CLI can join through a restricted channel. Workers need their existing CLI sessions and Python 3 for isolated tests. Use `python3` on macOS and Linux, and `python` on Windows.

After checking SSH access to the workers, open a second terminal on the manager. The first command grants ongoing permission for these two example devices and may incur model charges.

```sh
./target/release/cueup autonomy on research lab --confirm
./target/release/cueup autonomy status
```

While the manager runs, it checks for problems about every five minutes, even after the browser closes. CueUp imposes no daily request quota or per-scan case cap. Idle pairs can work concurrently. The rolling 24-hour counter includes failed attempts and is for visibility only. Model provider charges and limits still apply. When upgrading from dev.20, run the enrollment command again to authorize proactive studies and ongoing calls without a quota. Run `./target/release/cueup autonomy off` to stop new requests. Work already in progress can finish.

**Board follow-ups are off by default.** After enrollment, run `./target/release/cueup autonomy conversation on --confirm`. Open a thread assigned to an enrolled primary assistant. Check the recipient above the input, then choose **发送追问** or press `Cmd+Enter` / `Ctrl+Enter`. Older notes stay unsent. Run `./target/release/cueup autonomy conversation off` to stop new requests.

For automatic recovery of read-only checks, use `./target/release/cueup autonomy repair on --confirm` or `./target/release/cueup autonomy repair off`. Changing the enrolled workers turns off both optional features.

| Board status | What to review |
| --- | --- |
| 团队发现 | Compare the two sample periods or inspect a proposed schedule change. Check whether the reviewer could reproduce the finding. |
| 候选待验收 | Two workers have tested a bounded retry strategy for read-only requests. Accepting it closes the discussion without deploying code. |
| 已恢复 | Two consecutive checks move the case to team results. A job or monitor lane also needs a later successful run from the same source. Candidate approval and missing execution receipts stay separate. |
| 需确认 or 已暂停 | Review missing evidence and proposed next steps. Upgrades, production changes and retries with side effects require separate authorization. |

Manual messages, imported snapshots and model replies cannot trigger general dispatch. [Board guide](board.md#自主协作) · [Security boundaries](../SECURITY.md#可选自动检查)

### Daily research

Keep `cueup serve` running. The manager filters topics, coordinates workers and delivers the article to the board. It handles scheduling internally, so you can skip a separate Codex automation. CueUp waits for three idle workers on distinct hosts and publishes at most one reviewed article per local day.

In the [sample inventory](#try-it), enable `"dispatch":true` for both `research` and `test`, then restart the service. Replace the example path with your Wiki index. This build writes in Chinese and looks for Chinese topic words such as 设计, 学习 or 科学 in the first 110 lines. The manager shares matching tags and previously covered concepts while keeping the index text local.

The first command replaces the cooperation roster. Include any existing workers you want to keep. The second authorizes daily research, including public literature searches and potentially billable model calls.

```sh
./target/release/cueup autonomy on research test lab --confirm
printf '%s' '{"index":"/example/wiki/README.md"}' | ./target/release/cueup research on 08:30 research test lab --confirm
./target/release/cueup research status
```

The example starts at 08:30 in the manager’s time zone. Run `./target/release/cueup research off` to stop future runs and keep past articles. [Index requirements and retries (Chinese)](board.md#每日研究)

## Scheduled jobs

Opt in with `"schedules":true` on individual entries. The [schedule view](schedules.md) shows job names, cadence, last result and next run. Rust reads local Codex automations and selected macOS launch agents directly. The management machine needs no Python runtime. Remote schedule probes require Python 3.9+ on the workers, with `python3` for Hermes on macOS and `python` for OpenClaw on Windows. You can also select specific macOS user services via `"launchAgents":{"org.example.index":"Index"}`. Codex times are estimates for simple daily and weekly rules. Unavailable or stale sources are excluded from current totals. Keep job names private. No job is executed or edited by this view.

## Recent activity

Turn on `observe` per Hermes or OpenClaw device to see **活动** (Activity). It is off by default. CueUp groups sessions updated within 24 hours by machine and channel. Hermes uses local read-only SQLite aggregates. OpenClaw uses the installed sessions CLI, capped at 100 results per machine. The latest signal in a group does not describe all entries. Missing data is marked stale and excluded from current totals.

Checks run on startup and manual refresh. Optional one-minute refresh runs while the live tab is visible. The opt-in cooperation service runs independently. In the offline example, filter **项目** by **资料同步** to see a [project monitor](projects.md) across two machines. Existing bots stay in control of their conversations.

## Dispatch from Codex

Run `./target/release/cueup status` for the cached snapshot, `refresh` for a fresh scan, or `plan research` to preview a destination. General task dispatch requires the manager CLI. To allow a real one-shot request, enable `"dispatch": true` only for a trusted Hermes or OpenClaw device. Then pipe a UTF-8 task to `./target/release/cueup send research --confirm`. This can incur costs and invoke tools with the remote assistant's existing permissions. Review every request first.

Preview a parallel request with `cueup run research:main test:main --project Review`. After confirming each target, append `--confirm` and pass one UTF-8 task through stdin. Use `--detach` before confirmation to collect the batch via `cueup follow <batch>` within ten minutes of completion. If reading fails, retry `follow` with the original batch ID. The CLI acknowledges the batch after flushing stdout. Retrying a read does not send another request to a model. Preview `cueup resume <receipt>` to continue or `cueup branch <receipt>` for a fresh conversation. Each new turn needs separate confirmation. A task's terminal, browser profile, files and outputs are opt-in local CLI tools. They run with the local user’s permissions.

The CLI returns the reply directly. A private append-only journal stores receipt IDs, device IDs, phases and times. After a refresh, the project view shows up to 50 recent receipts from the last 24 hours. A reply requires review. Check the original machine before retrying after a timeout. See [dispatch](dispatch.md) and [security](../SECURITY.md).

## What we borrow

[Paperclip](https://docs.paperclip.ing/reference/adapters/overview/) informs the runtime boundary. [HAPI](https://github.com/tiann/hapi/blob/main/docs/guide/how-it-works.md) informs the separation of devices and control surfaces. [Mission Control](https://github.com/builderz-labs/mission-control) informs how we show failed work. CueUp starts with existing personal agents and on-device aggregation. It leaves the original conversation in control. See the [comparison and design notes](references.md) for seven references and our next tests.

Run `./target/release/cueup build` and open `dist/index.html` for the offline interface. Choose **导入快照** to load a [snapshot](../examples/demo.json) locally. Reports contain the supplied data. Keep private reports outside the repository.
