import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('公开网关示例只使用虚构的服务名、地址和环境变量名', () => {
  const doc = read('../docs/gateways.md')
  const urls = doc.match(/https?:\/\/[^\s"'`<>\])]+/gi) ?? []
  assert.ok(urls.length > 0 && urls.every(url => url === 'https://gateway.example.invalid/v1'),
    '网关文档只允许使用模拟地址')

  const examples = [...doc.matchAll(/```toml\s*([\s\S]*?)```/gi)]
  assert.equal(examples.length, 1, '只保留一份经过核对的网关配置')
  const allowed = new Set([
    'model_provider = "demo_gateway"',
    '[model_providers.demo_gateway]',
    'name = "Demo Gateway"',
    'base_url = "https://gateway.example.invalid/v1"',
    'wire_api = "responses"',
    'env_key = "DEMO_GATEWAY_API_KEY"',
  ])
  for (const raw of examples[0][1].split(/\r?\n/)) {
    const line = raw.trim().replace(/\s*=\s*/, ' = ')
    if (line) assert.ok(allowed.delete(line), '示例包含未审核的配置项或值')
  }
  assert.equal(allowed.size, 0, '模拟配置缺少必要字段')
})

test('离线演示数据不带连接地址或认证字段', () => {
  JSON.parse(read('../examples/demo.json'), (key, value) => {
    assert.ok(!/^(?:address|alias|host|endpoint|base_?url|env_?key|api_?key|password|token|authorization)$/i.test(key),
      '演示快照包含连接或认证字段')
    if (typeof value === 'string') {
      assert.ok(!/:\/\/|(?:\d+\.){3}\d+/.test(value), '演示快照包含服务地址')
    }
    return value
  })
})
