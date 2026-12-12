# 可选的外部 AI 网关

CrewUP 自身不调用模型。若某一台工作机通过网关使用 AI，请只在那台工作机的客户端配置。其他工作机可以继续使用不同的服务。设备清单只标注检查类型和 SSH 别名。

## Agentbobo 与 Codex

[Agentbobo](https://agentbobo.chat) 是可选的外部网关。下面以支持 Responses API 的 Codex 客户端为例。网关不是运行 CrewUP 的前提。

| 项目 | 示例 |
| --- | --- |
| 服务入口 | `https://agentbobo.chat` |
| API 根地址 | `https://agentbobo.chat/v1` |
| 模型目录 | `GET /v1/models` |
| 对话接口 | `POST /v1/responses` |

按 [Codex 自定义提供商文档](https://learn.chatgpt.com/docs/config-file/config-advanced) 合并用户级配置，保留已有设置。以下示例只引用环境变量的名称。由本机凭据管理器在启动客户端时为该进程提供对应值。不要把它填进 TOML 或共享脚本。

```toml
[model_providers.agentbobo]
name = "Agentbobo"
base_url = "https://agentbobo.chat/v1"
wire_api = "responses"
env_key = "AGENTBOBO_API_KEY"
```

要使用该提供商，在配置文件顶层选择 `model_provider = "agentbobo"`，并选择你的网关账号可用的模型。上面的表本身不会切换现有默认模型。若客户端支持凭据命令，也可以用系统钥匙串按需提供凭据，届时移除 `env_key`，只保留一种认证方式。

先用不含私人材料的短请求确认支持目标接口。模型列表可读取不保证推理一定成功。外部网关能收到请求中的提示词和客户端提交的上下文，可能产生费用。评估数据边界后再打开真实项目。密钥仅置于运行模型的设备，不向 CrewUP 上传。

## Using another gateway

Configure the AI client on the worker. For an OpenAI-compatible Responses provider, choose a supported model and its API base URL. Supply the credential through the worker's own credential manager. No gateway setting belongs in the CrewUP inventory, browser or reports.
