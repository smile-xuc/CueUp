// The recognition object belongs to one draft. Never write into another scope.
;(function(root){
  'use strict'
  const errors={
    'not-allowed':'麦克风权限未开启，请检查浏览器权限或使用键盘听写。',
    'service-not-allowed':'浏览器不允许语音识别，可以使用键盘听写。',
    'no-speech':'没有听清，请再说一次。',
    'audio-capture':'找不到可用麦克风，请检查输入设备。',
    'network':'语音服务连接失败，请改用键盘听写或文字。',
    'language-not-supported':'当前识别服务不支持普通话，请改用键盘听写。'
  }
  function create({Recognition,secure,read,write,state}){
    let session=null
    function finish(s,message,abort=false){
      if(s!==session)return
      session=null
      clearTimeout(s.timeout)
      if(s.rec){
        s.rec.onresult=s.rec.onerror=s.rec.onend=s.rec.onstart=null
        if(abort)try{s.rec.abort()}catch{}
      }
      if(s.base!==undefined){
        const transcript=s.final.trim()
        const out=transcript?s.prefix+transcript+s.suffix:s.base
        if(out.length>1600){
          write(s.base)
          message='转写后超过 1,600 字，已保留原草稿。请分段听写。'
        }else{
          write(out)
          if(!message)message=transcript?'听写已结束 · 请核对后发送':'没有识别到文字，已保留原草稿。'
        }
      }
      state('idle',message)
    }
    function listen(s,local){
      if(session!==s)return
      clearTimeout(s.timeout)
      const {text,start,end}=read()
      Object.assign(s,{base:text,prefix:text.slice(0,start),suffix:text.slice(end),final:'',phase:'listening'})
      try{
        const rec=s.rec=new Recognition()
        rec.lang='zh-CN'
        rec.interimResults=true
        rec.continuous=false
        rec.maxAlternatives=1
        if(local){
          rec.processLocally=true
          if(rec.processLocally!==true)throw Error()
        }
        rec.onresult=e=>{
          if(s!==session)return
          let final='',interim=''
          for(const part of Array.from(e.results)){
            if(part.isFinal)final+=part[0].transcript
            else interim+=part[0].transcript
          }
          s.final=final
          write((s.prefix+final+interim+s.suffix).slice(0,1600))
        }
        rec.onerror=e=>finish(s,errors[e.error]||'听写已中断，请检查草稿。',true)
        rec.onend=()=>finish(s,'')
        state('listening',local?'本机听写中 · 点按结束':'浏览器听写中 · 点按结束')
        s.timeout=setTimeout(stop,60000)
        rec.start()
      }catch{finish(s,'无法开始听写。请检查权限或使用键盘听写。',true)}
    }
    function stop(){
      const s=session
      if(!s)return
      if(s.phase!=='listening')return cancel()
      s.phase='ending'
      clearTimeout(s.timeout)
      state('ending','正在结束听写…')
      s.timeout=setTimeout(()=>finish(s,'',true),2500)
      try{s.rec.stop()}catch{finish(s,'',true)}
    }
    function cancel(){
      if(session)finish(session,'',true)
    }
    async function start(){
      if(session)return stop()
      if(!secure||!Recognition){
        state('idle',secure?'当前浏览器没有语音识别接口。请在输入框使用系统键盘听写。':'麦克风需要安全页面。可使用系统键盘听写。')
        return
      }
      const s=session={phase:'checking'}
      state('checking','检查本机普通话识别…')
      function ask(){
        if(session!==s||s.phase!=='checking')return
        clearTimeout(s.timeout)
        s.phase='permission'
        state('permission','未确认本机普通话识别。浏览器可能将音频传到外部服务。本次允许吗？')
      }
      s.timeout=setTimeout(ask,2500)
      try{
        if('processLocally' in Recognition.prototype&&typeof Recognition.available==='function'){
          const status=await Recognition.available({langs:['zh-CN'],processLocally:true})
          if(session!==s||s.phase!=='checking')return
          if(status==='available')return listen(s,true)
        }
      }catch{}
      ask()
    }
    return {start,stop,cancel,allow:()=>{if(session?.phase==='permission')listen(session,false)},active:()=>!!session}
  }
  if(typeof module!=='undefined')module.exports={create}
  else root.CueDictation={create}
})(globalThis)
