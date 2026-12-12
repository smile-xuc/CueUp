import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import Desk from '../src/model.js'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
export async function report(snapshot = null, { live = false } = {}) {
  if (live && snapshot === null) throw Error('需要本机快照')
  const example = snapshot === null
  snapshot = Desk.display(example ? JSON.parse(await read('examples/demo.json')) : snapshot)
  const code = (await read('src/model.js')) + '\n' + (await read('src/app.js'))
  const digest = createHash('sha256').update(code).digest('base64')
  const content = { DIGEST:digest, CODE:code, STYLE:await read('src/style.css'),
    CONNECT:live ? "'self'" : "'none'",
    SEED: JSON.stringify({snapshot,example,live}).replaceAll('<','\\u003c') }
  return (await read('src/template.html')).replace(/__(STYLE|CODE|DIGEST|SEED|CONNECT)__/g, (_,key)=>content[key])
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    let buf=''
    if (process.argv[2] === '--stdin') {
      process.stdin.setEncoding('utf8')
      for await (const chunk of process.stdin) {
        buf+=chunk
        if (Buffer.byteLength(buf)>524288) throw Error('size')
      }
    } else if (process.argv.length > 2) throw Error('option')
    const value=process.argv[2] ? JSON.parse(buf) : null
    if(process.argv[2] && value===null) throw Error('empty')
    process.stdout.write(await report(value))
  } catch {
    console.error('报告生成失败，请检查文件、快照格式和大小。用法见 README.md。')
    process.exitCode=1
  }
}
