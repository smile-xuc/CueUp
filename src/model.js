(function (root) {
  'use strict'
  const state = Object.freeze({ running: '执行中', waiting: '待处理', review: '待验收', accepted: '已验收', unknown: '待核实' })
  const source = Object.freeze({ desk: '工作台', telegram: 'Telegram', local: '本机', app: '手机 App' })
  const check = Object.freeze({ process: '进程存在', listener: '端口监听', cli: '命令可用', unknown: '未核实' })
  function expect(ok, message) {
    if (!ok) throw new Error(message)
  }
  function fields(item, allowed) {
    expect(item && typeof item === 'object' && !Array.isArray(item) &&
      Object.keys(item).every(k => allowed.includes(k)), '快照中包含不支持的字段')
  }
  function label(s, max = 60) {
    expect(typeof s === 'string' && s.trim() && s.length <= max &&
      !/[\u0000-\u001f<>\u202a-\u202e\u2066-\u2069]/u.test(s), '文本字段不合法')
  }
  function id(s, seen) {
    expect(typeof s === 'string' && /^[a-z0-9_-]{1,36}$/.test(s) && !seen.has(s), '标识无效或重复')
    seen.add(s)
  }
  function validate(data) {
    fields(data, ['schema', 'capturedAt', 'devices', 'runs'])
    expect(data.schema === 1 && typeof data.capturedAt === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/.test(data.capturedAt) &&
      Number.isFinite(Date.parse(data.capturedAt)), '需要版本 1 和带时区的采集时间')
    expect(Array.isArray(data.devices) && data.devices.length > 0 && data.devices.length <= 100 &&
      Array.isArray(data.runs) && data.runs.length <= 500, '设备或运行记录数量不合法')
    const devices = new Set(), runs = new Set()
    for (const d of data.devices) {
      fields(d, ['id','name','os','runtime','link','check','sessions24h'])
      id(d.id, devices)
      for (const v of [d.name,d.os,d.runtime]) label(v, 36)
      expect(['local','reachable','unknown'].includes(d.link) && typeof d.check === 'string' && Object.hasOwn(check,d.check), '设备检查结果无效')
      if (d.sessions24h !== undefined) expect(Number.isSafeInteger(d.sessions24h) && d.sessions24h >= 0, '会话计数无效')
    }
    for (const r of data.runs) {
      fields(r, ['id','title','project','device','source','state','evidence'])
      id(r.id, runs)
      label(r.title)
      if (r.project !== null) label(r.project, 40)
      if (r.evidence !== null) label(r.evidence, 96)
      expect(devices.has(r.device) && typeof r.source === 'string' && typeof r.state === 'string' &&
        Object.hasOwn(source,r.source) && Object.hasOwn(state,r.state), '运行记录无法关联')
      expect(r.state !== 'accepted' || !!r.evidence, '已验收的任务必须提供证据摘要')
    }
    return data
  }
  function filter(data, device = '', project = '') {
    return data.runs.filter(r => (!device || r.device === device) &&
      (project === '' || project === r.project))
  }
  function summary(data, entries = data.runs) {
    return {
      reached: data.devices.filter(d => d.link !== 'unknown').length,
      projects: [...new Set(data.runs.map(r => r.project).filter(p => p !== null))],
      pending: entries.filter(r => ['waiting','review','unknown'].includes(r.state)).length
    }
  }
  const api = { state, source, check, validate, filter, summary }
  if (typeof module !== 'undefined') module.exports = api
  else root.Desk = api
})(globalThis)
