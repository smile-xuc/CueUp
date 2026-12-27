// Keep sidebar labels, search terms and explicit voice navigation in sync.
;(function(root){
  'use strict'
  const primary=[
    {id:'inbox',title:'收件箱',sub:'待我处理、团队结果和未读动态',aliases:['工作收件箱','待处理','未读','验收','异常','回复']},
    {id:'tasks',title:'全部任务',sub:'按项目或设备查进度',aliases:['工作模式','任务列表','任务队列']}
  ]
  const groups=[
    {title:'工作与计划',items:[
      {id:'projects',title:'项目进展',sub:'按项目查看交付和异常',aliases:['项目','监测']},
      {id:'schedules',title:'定时任务',sub:'下次运行时间和上次结果',aliases:['计划','排期','定时计划']},
      {id:'records',title:'执行记录',sub:'按时间追查失败和中断',aliases:['运行记录','历史','日志']},
      {id:'sideBoard',title:'协作留言板',sub:'看待办、进展和复核结果',icon:'activity',aliases:['留言板','协作关系网','协作关系']}
    ]},
    {title:'设备与助手',items:[
      {id:'devices',title:'设备管理',sub:'检查连接和助手状态',aliases:['设备概览','设备状态']},
      {id:'activity',title:'会话活动',sub:'查看各渠道的活跃情况',aliases:['最近活动','会话记录']},
      {id:'showGuide',title:'工作建议',sub:'发现设备，选择合适的工作机',icon:'tree',aliases:['设备发现','发现设备','调度建议']},
      {id:'addBot',title:'添加 Bot',sub:'给设备添加助手角色',icon:'plus',aliases:['添加助手','添加角色']}
    ]}
  ]
  const destinations=[...primary,...groups.flatMap(g=>g.items),
    {id:'overview',icon:'tree',title:'全景',sub:'查看设备拓扑和团队状态',aliases:['调度中心','协作全景','拓扑图']}]
  function command(text){
    const name=text.normalize('NFKC').replace(/\s+/g,'').replace(/[。!?]+$/,'')
    if(/^(?:请|帮我)?(?:看一下|看看|查看)?(?:协作留言板|留言板|协作关系网?|谁在帮谁)$/.test(name))return 'sideBoard'
    const match=/^(?:请|帮我)?(?:打开|进入|切换到|转到)(.+)$/.exec(name)
    if(!match)return
    return destinations.find(item=>[item.title,...item.aliases].some(k=>k.replace(/\s+/g,'')===match[1]))?.id
  }
  const api={primary,groups,destinations,command}
  if(typeof module!=='undefined')module.exports=api
  else root.CueNavigation=api
})(globalThis)
