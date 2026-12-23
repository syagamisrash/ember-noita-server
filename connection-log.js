const fs=require('node:fs')
const path=require('node:path')

// Never serialize packets, remote URLs, close text, credentials or player names.
module.exports=function connectionLog(home,version){
  const file=home&&path.join(home,'connection.log')
  let lines=[],size=0,failed=false
  if(file)try{
    fs.mkdirSync(home,{recursive:true})
    if(fs.existsSync(file)&&fs.statSync(file).size<=524288){
      lines=fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(s=>s+'\n')
      size=Buffer.byteLength(lines.join(''))
    }
  }catch{failed=true}
  function write(event,details={}){
    const line=JSON.stringify({at:new Date().toISOString(),version,event,...details})+'\n'
    lines.push(line)
    size+=Buffer.byteLength(line)
    const trim=size>524288
    if(trim)while(size>262144&&lines.length)size-=Buffer.byteLength(lines.shift())
    if(!file)return
    try{
      if(trim||failed)fs.writeFileSync(file,lines.join(''))
      else fs.appendFileSync(file,line)
      failed=false
    }catch{
      if(!failed)console.warn('Cannot write connection.log')
      failed=true
    }
  }
  function observe(w){
    const opened=Date.now(),seconds=new Map()
    let lastRx=opened,lastPong,largestQueue=0
    function sample(){
      const sec=Math.floor(Date.now()/1000)
      for(const key of seconds.keys())if(sec-key>=10)seconds.delete(key)
      if(!seconds.has(sec))seconds.set(sec,{sec,tx:0,rx:0,txBytes:0,rxBytes:0,moves:0,video:0})
      largestQueue=Math.max(largestQueue,w.bufferedAmount||0)
      return seconds.get(sec)
    }
    w.recordSend=(m,n)=>{
      const s=sample()
      s.tx++;s.txBytes+=n
      if(m.event==='PlayerMove')s.moves++
      if(m.type==='video')s.video++
    }
    w.on('message',data=>{
      lastRx=Date.now()
      const s=sample()
      s.rx++;s.rxBytes+=data.length
    })
    w.on('pong',()=>{lastPong=Date.now()})
    return {
      log:(event,details)=>write(event,{relayId:w.relayId,...details}),
      heartbeat(){lastPong=Date.now()},
      summary(){
        sample()
        const now=Date.now()
        return {durationMs:now-opened,lastRxMs:now-lastRx,heartbeatAgeMs:lastPong&&now-lastPong,
          peakQueueBytes:largestQueue,queueBytes:w.bufferedAmount,traffic:[...seconds.values()]}
      }
    }
  }
  return {write,observe,read:()=>lines.join('')}
}
