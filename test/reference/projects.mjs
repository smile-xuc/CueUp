import Desk from '../../src/model.js'

// Only trusted launchers supply the definitions. A reader can return metrics, never HTML or commands.
export async function withProjects(snapshot, definitions, now = Date.now()) {
  const runs = await Promise.all(definitions.map(async ({ id, project, title, device, evidence = null, read }) => {
    const row = { id, project, title, device, evidence, source: 'monitor' }
    try {
      const metrics = await read()
      if (metrics==null) throw Error('missing')
      const state = Desk.monitorState(metrics)
      const age = now - Date.parse(metrics.asOf)
      if (age < -300000) throw Error('clock')
      return { ...row, metrics, state: age > 300000 ? 'stale' : state }
    } catch {
      return { ...row, metrics: null, state: 'unknown' }
    }
  }))
  return Desk.validate({ ...snapshot, runs: [...snapshot.runs, ...runs] })
}
