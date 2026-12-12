# 安全边界 / Security

CrewUP 的本机服务仅监听 IPv4 回环地址。请使用自己的受信任账号运行，避免共享系统账号、反向代理或公网转发。本机其他进程仍有机会访问该服务。浏览器同源检查不能代替用户认证。

管理端信任其运行代码、SSH 客户端、SSH 配置和设备清单。请从仅本人可写的目录启动经过检查的副本。远端账号应采用最小权限。当前仅执行固定的只读命令，服务不替远端用户实施操作系统级隔离。

请勿上传真实清单、密钥、会话正文、业务截图或含敏感信息的报告。提交问题前请换成合成数据。安全问题请通过 GitHub 仓库 Security 页面提供的私密渠道联系维护者，若没有可用的私密入口，请先请求联系方式，避免在公开问题中披露敏感细节。

Run only trusted code on a private machine. Keep the server on loopback. Other local processes may access its data. Use least-privilege SSH accounts and synthetic reports in public discussions. Please report security issues privately.
