// Compatibility launcher for earlier CLI invocations. The application runs in Rust.
import {spawnSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'

export function main(args=process.argv.slice(2),options={stdio:'inherit'}){
  const root=fileURLToPath(new URL('../Cargo.toml',import.meta.url))
  const result=spawnSync('cargo',['run','--quiet','--locked','--release','--manifest-path',root,'--bin','cueup','--',...args],options)
  if(options.stdio==='inherit'){
    if(result.error)console.error('CueUp 启动失败，请确认已安装 Rust 和 Cargo。')
    process.exitCode=result.status??1
  }
  return result
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)main()
