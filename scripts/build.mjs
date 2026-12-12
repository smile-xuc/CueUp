import { mkdir, writeFile } from 'node:fs/promises'
import { report } from './report.mjs'
const dir = new URL('../dist/', import.meta.url)
await mkdir(dir, {recursive:true})
await writeFile(new URL('index.html',dir), await report())
console.log('演示版已生成，打开 dist/index.html 即可。')
