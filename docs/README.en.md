# CrewUP

A local-first workspace for your computers, AI assistants and projects. See what each machine can run and follow a project across devices without replacing your existing assistants.

[中文](../README.md) · [Demo download](https://github.com/smile-xuc/CrewUP/releases/tag/v0.1.0) · [MIT license](../LICENSE)

![Project view with simulated tasks and evidence](preview.png)

## Try it

Open the standalone demo in a browser or run these commands with Node.js 20 or later. No package installation or AI credentials are required.

```sh
git clone https://github.com/smile-xuc/CrewUP.git
cd CrewUP
npm test
npm start
```

Visit [127.0.0.1:4178](http://127.0.0.1:4178/). The UI is currently in Chinese. Select **演示数据** for fictional examples, **我的设备** for your machines and **刷新设备** for a fresh check.

By default only the local Codex executable is checked. For remote checks, use a trusted, private checkout on macOS or Linux with an existing SSH configuration. Save a device inventory outside the repository at `~/.local/share/CrewUP/devices.json` and restart the service.

```json
[
  {"id":"desk","name":"Local","profile":"local"},
  {"id":"lab","name":"Lab","profile":"linux","alias":"lab-linux"}
]
```

Replace the example alias with a trusted SSH alias. The optional profiles check Hermes on macOS (`hermes`), the OpenClaw loopback listener on Windows (`openclaw`), and Codex on Linux (`linux`). A successful check does not imply that an assistant is idle or ready. See [security](../SECURITY.md).

## Scope of v0.1.0

Device checks run once at startup and on manual refresh. Run records, project ownership and evidence come from an imported snapshot or the demo. There is no task dispatch, background synchronization, Telegram integration or model call in this release.

Run `npm run build` and open `dist/index.html` for the offline interface. Choose **导入快照** to load a [snapshot](../examples/demo.json) locally. Reports contain the supplied data. Keep private reports outside the repository.
