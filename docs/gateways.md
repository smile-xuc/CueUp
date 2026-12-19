# AI 网关配置示例

运行离线演示和快照问答无需网关、账号或密钥。管理机可单独启用[工作台对话模型](dialogue.md#可选的自由对话)，逐次检查后发送文字。每台工作机也可以在自己的 AI 客户端中独立选择模型服务。下文介绍工作机配置。

## 模拟配置

下面以 Codex 的提供商配置为例。服务名称、域名和环境变量名均为虚构示例。`.invalid` 地址仅用于展示，不能用于实际调用。

```toml
model_provider = "demo_gateway"

[model_providers.demo_gateway]
name = "Demo Gateway"
base_url = "https://gateway.example.invalid/v1"
wire_api = "responses"
env_key = "DEMO_GATEWAY_API_KEY"
```

## 在工作机上使用

只在工作机的私人客户端配置里填写自己的服务地址并选择支持的模型。`env_key` 填环境变量名，由工作机的凭据管理器向客户端提供实际值。请勿将连接信息或凭据放进 CueUp 的设备清单、示例、截图或报告。

外部服务可能收到提示词和项目上下文，也可能产生费用。请先用虚构内容验证请求。

## Example gateway

The offline demo needs no gateway or credentials. The provider, `.invalid` address and environment variable above are fictional. Configure your own service privately in the worker's AI client. Keep connection details and credentials out of CueUp inventories, examples, screenshots and reports.
