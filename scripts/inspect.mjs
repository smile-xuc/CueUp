// Explicitly selected local directory, one non-recursive workflow directory.
// Never follow links, print project contents or run package scripts.
import {constants,open,lstat,readdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import Guide from '../src/guide-model.js'

async function directory(path){
  try{
    const stat=await lstat(path)
    if(!stat.isDirectory())throw Error()
    return path
  }catch(e){if(e.code!=='ENOENT')throw e}
}
async function inspect(project){
  const root=await directory(resolve(project))
  if(!root)throw Error()
  const files=[]
  async function add(path,name){
    if(files.length>=24)throw Error()
    let f
    try{
      const source=join(path,name)
      if(!(await lstat(source)).isFile())throw Error()
      f=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      const stat=await f.stat()
      if(!stat.isFile()||stat.size>262144)throw Error()
      const data=Buffer.alloc(stat.size)
      if((await f.read(data)).bytesRead!==stat.size)throw Error()
      files.push({name,text:data.toString()})
    }catch(e){if(e.code!=='ENOENT')throw e}finally{await f?.close()}
  }
  for(const name of Guide.manifests)await add(root,name)
  const github=await directory(join(root,'.github'))
  const flow=github&&await directory(join(github,'workflows'))
  if(flow)for(const name of (await readdir(flow)).sort()){
    if(Guide.accepted.test(name)&&/\.ya?ml$/i.test(name))await add(flow,name)
  }
  const profile=Guide.inspect(files)
  return {preview:true,profile,tips:Guide.tips(profile),verified:false}
}
try{
  if(process.argv.length!==3)throw Error()
  console.log(JSON.stringify(await inspect(process.argv[2]),null,2))
}catch{
  console.error('请选择一个含清单或工作流的项目目录。仅支持普通文件，每个最多 256 KiB，总计最多 24 个。')
  process.exitCode=1
}
