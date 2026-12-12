# 贡献指南 / Contributing

1. 说明一个可复现的使用场景。涉及设备时，请注明操作系统、助手版本和预期状态。
2. 只读适配器应有明确的输入范围、超时和失败状态。仅返回允许展示的字段，不返回原始命令输出。
3. 测试使用合成数据。先运行 `cargo fmt --check` 和 `cargo clippy --locked --all-targets -- -D warnings`。运行 `npm test` 覆盖 Rust 原生测试和旧版兼容测试，再执行 `npm run build`。兼容测试需要 Node.js 20+、Python 3.9+ 及 sqlite3 标准库。界面变更请验证桌面与窄屏，并分别检查示例和真实数据的标注。
4. 提交前检查差异，排除私人配置、日志、真实报告、账号与密钥。

Contributions are welcome. Explain the use case, add tests with synthetic data and run both commands above. Keep dashboard adapters read-only, bounded and explicit about what each signal proves. Test dispatch separately with simulated responses.
