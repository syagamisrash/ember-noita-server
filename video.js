// Room-scoped video relay. A replay is accepted only after a local death notification.
function jpeg(data){
  if(typeof data!=='string'||data.length>40000||!/^\/9j\/[A-Za-z0-9+/]+=*$/.test(data))return false
  const b=Buffer.from(data,'base64')
  if(b.length<20||b.readUInt16BE(b.length-2)!==0xffd9)return false
  let size=false
  for(let i=2;i+4<=b.length;){
    if(b[i]!==255)return false
    const kind=b[i+1],len=b.readUInt16BE(i+2)
    if(len<2||i+2+len>b.length)return false
    if(kind===0xda)return size
    if(kind===0xc0){
      if(size||len<8||b.readUInt16BE(i+5)!==180||b.readUInt16BE(i+7)!==320)return false
      size=true
    }else if(![0xe0,0xe1,0xdb,0xc4,0xdd].includes(kind))return false
    i+=2+len
  }
  return false
}
function death(m){
  return (m.event==='PlayerDeath'&&!m.payload?.isWin)||m.event==='RespawnPenalty'||
    (m.event==='CustomModEvent'&&m.payload?.name==='NemesisRespawn')
}
function relay(r,w,m,send,now=Date.now()){
  if(!r.started)return
  if(m.type==='videoOptions'){
    w.share=m.share===true
    w.receive=m.receive===true
    if(!w.share){w.clipLeft=0;w.clipUntil=0}
    if(!w.receive)w.watch=null
  }
  if(!w.ready)return
  if(m.type==='captureState'&&['ok','failed','foreground'].includes(m.state))w.captureState=m.state
  if(m.type==='game'&&w.share&&death(m)){
    w.clipUntil=now+7500;w.clipLeft=25
  }
  if(m.type==='watch'&&w.receive){
    const target=[...r.people].find(p=>p.id===m.id&&p!==w&&p.share&&p.ready)
    w.watch=target?.id;w.watchUntil=now+1100
    if(target)send(target,{type:'demand'})
    send(w,{type:'captureState',id:m.id,state:target?(target.captureState||'waiting'):'offline'})
  }
  if(m.type!=='video'||!w.share||!jpeg(m.data))return
  w.captureState='ok'
  const replay=m.replay===true
  const tick=replay?'lastReplay':'lastLive'
  if(now-w[tick]<125)return
  if(replay){
    if(!w.clipLeft||now>w.clipUntil)return
    w.clipLeft--
  }
  w[tick]=now
  for(const p of r.people){
    if(p===w||!p.ready||!p.receive||p.bufferedAmount>64000)continue
    if(replay||(p.watch===w.id&&now<p.watchUntil))
      send(p,{type:'video',id:w.id,replay,data:m.data})
  }
}
module.exports={jpeg,death,relay}
