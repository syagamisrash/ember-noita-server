const http = require('node:http')
const {bank}=require('./bank')
const {relay}=require('./video')
const {randomUUID,randomInt} = require('node:crypto')
const colors=['Red','Blue','Green']
const VERSION='0.24.12'
const RELAY_VERSION='0.25.11'
function updateNotice(version,latest=VERSION){
  const valid=typeof version==='string'&&/^\d{1,6}\.\d{1,6}(?:\.\d{1,6})?$/.test(version)
  if(valid){
    const current=version.split('.').map(Number),target=latest.split('.').map(Number)
    let diff=0
    for(let i=0;i<3&&!diff;i++)diff=(target[i]||0)-(current[i]||0)
    if(diff<=0)return
  }
  const from=valid?'現在のEmber '+version+'　':''
  return {type:'notice',update:true,latest,message:from+'推奨版 '+latest+'　Emberを更新してください。配布元から新版のZIPを入手し、別フォルダーに展開して Ember.cmd を起動してください。'}
}
// Inventory is display-only. Never relay asset paths or arbitrary mod fields.
function perkIds(input){
  if(!Array.isArray(input))return []
  return input.slice(0,10).filter(id=>typeof id==='string'&&/^[-.\w]{1,128}$/.test(id))
}
function wandList(input){
  function list(a,max){
    if(a&&typeof a==='object'&&!Object.keys(a).length)return []
    if(!Array.isArray(a)||a.length>max)throw Error()
    return a
  }
  const spells=a=>list(a,512).map(id=>{
    if(typeof id!=='string'||!/^[-.\w]{1,128}$/.test(id))throw Error()
    return id
  })
  try{
    const result=list(Array.isArray(input)?input.slice(0,4):input,4).map(w=>{
      const stats={shuffleDeckWhenEmpty:w.stats.shuffleDeckWhenEmpty===true}
      for(const key of ['inven_slot','manaMax','manaChargeSpeed','reloadTime','actionsPerRound','deckCapacity','fireRateWait','spreadDegrees']){
        const v=w.stats[key]
        if(!Number.isFinite(v)||Math.abs(v)>1e9)throw Error()
        stats[key]=v
      }
      if(!Number.isInteger(stats.inven_slot)||stats.inven_slot<0||stats.inven_slot>3)throw Error()
      return {stats,deck:spells(w.deck),alwaysCast:spells(w.alwaysCast)}
    }).sort((a,b)=>a.stats.inven_slot-b.stats.inven_slot)
    if(JSON.stringify(result).length<56000)return result
  }catch{}
}
function shuffle(list){
  for(let i=list.length-1;i>0;i--){
    const j=randomInt(i+1)
    ;[list[i],list[j]]=[list[j],list[i]]
  }
  return list
}
function distribute(people,count){
  const teams=shuffle(colors.slice(0,count))
  shuffle([...people]).forEach((player,i)=>{player.team=teams[i%count]})
}
const validSeed=n=>Number.isInteger(n)&&n>=1&&n<=0xffffffff
function newSeed(value){
  return value==null||value===0||value===''?randomInt(1,0x100000000):value
}
const {WebSocketServer} = require('ws')

function send(ws, data) {
  if (ws?.readyState !== 1) return
  if (ws.bufferedAmount > 262144) {
    if(ws.relayId)return ws.close(4009,'send backlog')
    ws.backlog=true
    return ws.terminate()
  }
  const message=JSON.stringify(data)
  ws.recordSend?.(data,Buffer.byteLength(message))
  ws.send(message)
}
function game(event, payload={}) { return {event,payload} }
const finite = n => Number.isFinite(n) && Math.abs(n)<1e9
const str = (s,n=48) => typeof s==='string' && s.length<=n && !/[\x00-\x1f]/.test(s)
function roomRules(mode,input,seed){
  const coop=mode==='Together'?input:null
  const gold=input?.gold
  return {seed,gold:Number.isInteger(gold)&&gold>=0&&gold<=1000000?gold:0,
    teams:mode!=='Together'&&input?.teams===true,explore:mode!=='Together'&&input?.explore===true,
    starterPerks:mode==='Nemesis'&&input?.starterPerks===true,
    noTeleport:mode!=='Together'&&input?.noTeleport===true,
    hearts:mode==='Together'&&coop?.hearts!==false,orbs:coop?.orbs===true,shift:coop?.shift===true,steve:coop?.steve===true,
    perks:['team','all'].includes(coop?.perks)?coop.perks:'off',
    death:['full_respawn','weak_respawn','end'].includes(coop?.death)?coop.death:mode==='Together'?'weak_respawn':'full_respawn'}
}
const material=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(s)
// Public ghost appearance only. Never forward arbitrary asset paths or inventory.
function ghostWand(a){
  if(!Array.isArray(a)||a.length!==6||typeof a[0]!=='string'||!(/^[wi]_[a-zA-Z0-9_-]{1,64}$/).test(a[0]))return
  const [key,r,sx,sy,x,y]=a
  if(![r,sx,sy,x,y].every(finite)||Math.abs(x)>128||Math.abs(y)>128||Math.abs(r)>100)return
  return [key,r,sx<0?-1:1,sy<0?-1:1,x,y]
}
function sanitize({event,payload:p}, userId, mode, rules={}) {
  if (!p || typeof p!=='object') return
  if(mode==='Together'&&event==='AngerySteve'&&rules.steve)return game(event,{userId})
  if(mode==='Together'&&event==='RespawnPenalty'&&rules.death==='weak_respawn')return game(event,{userId,deaths:0})
  if(event==='PlayerPickup'&&mode==='Together'){
    if(p.heart&&p.orb)return
    if(rules.hearts&&typeof p.heart?.hpPerk==='boolean')return game(event,{userId,heart:{hpPerk:p.heart.hpPerk}})
    const id=p.orb?.id
    if(rules.orbs&&Number.isInteger(id)&&id>=0&&id<=65535)return game(event,{userId,orb:{id}})
    return
  }
  if(event==='PlayerMove'){
    const f=p.frames
    if(!Array.isArray(f)||!f.length||f.length>120)return
    const frames=[]
    for(const v of f.slice(-15)){
      if(!finite(v?.x)||!finite(v?.y))return
      frames.push({x:v.x,y:v.y,wand:ghostWand(v.wand),scaleX:v.scaleX===-1?-1:1,armScaleY:v.armScaleY===-1?-1:1,
        armR:finite(v.armR)?v.armR:0,anim:Number.isInteger(v.anim)&&v.anim>0&&v.anim<64?v.anim:1,
        held:Number.isInteger(v.held)&&v.held>=0&&v.held<=7?v.held:-1})
    }
    const {x,y}=frames.at(-1)
    return game('PlayerPos',{x,y,userId,frames})
  }
  if(event==='PlayerUpdate'){
    const q={userId}
    for(const k of ['curHp','maxHp'])if(finite(p[k]))q[k]=p[k]
    if(Number.isInteger(p.ng)&&p.ng>=0&&p.ng<=1000000)q.ng=p.ng
    if(p.stock===0||p.stock===1)q.stock=p.stock
    if(str(p.location,128))q.location=p.location
    return game(event,q)
  }
  if(event==='PlayerDeath')return game(event,{userId,isWin:p.isWin===true})
  if(event!=='CustomModEvent')return
  if(mode==='Together'){
    const q={userId,name:p.name}
    switch(p.name){
      case 'TeamPerk':
        if(!['team','all'].includes(rules.perks)||!material(p.id))return
        q.id=p.id
        break
      case 'FungalShift': {
        const materials=p.from?.materials
        if(!rules.shift||!Array.isArray(materials)||!materials.length||materials.length>128||
          !materials.every(material)||!material(p.to?.material))return
        q.from={materials}
        if(material(p.from.name_material))q.from.name_material=p.from.name_material
        q.to={material:p.to.material}
        break
      }
      case 'CoopSampoPickup': q.orbs=finite(p.orbs)?p.orbs:0;break
      case 'CoopSampoUnlock': case 'CoopBossFightStart':break
      case 'PlayerPOI':
        if(!str(p.message,256)||!finite(p.x)||!finite(p.y))return
        Object.assign(q,{message:p.message,x:p.x,y:p.y});break
      default:return
    }
    return game(event,q)
  }
  const q={name:p.name,userId}
  if(str(p.team,32))q.team=p.team
  for(const k of ['x','y','nemesisPoint'])if(finite(p[k]))q[k]=p[k]
  switch(p.name){
    case 'NemesisAbility':
      if(!str(p.ability,80)||!p.ability)return
      if(p.ng===0||p.ng===1)q.ng=p.ng
      q.ability=p.ability
      break
    case 'NemesisEnemy':
      if(!str(p.file,160)||!/^data\/entities\/animals\/[\w/-]+\.xml$/.test(p.file))return
      q.file=p.file
      q.icon=str(p.icon,160)&&/^data\/[\w/-]+\.png$/.test(p.icon)?p.icon:'data/ui_gfx/empty.png'
      break
    case 'NemesisKolmisilmaDefeated':
      if(!finite(p.number))return
      q.number=p.number
      break
    case 'NemesisRespawn': break
    default:return
  }
  return game(event,q)
}
function lobby(port=8080,host='127.0.0.1',graceMs=600000,secondMs=1000){
  const server=http.createServer((req,res)=>res.end('Relay online\n'))
  const hub=new WebSocketServer({server,path:'/play',maxPayload:65536})
  // ws re-emits HTTP bind errors. The LAN launcher retries them on server.
  hub.on('error',err=>{if(server.listening)console.warn(err.message)})
  const rooms=new Map()
  const list=()=>[...rooms.values()].filter(r=>!r.host.offline).map(r=>({name:r.name,mode:r.mode,count:r.people.size,locked:!!r.password,started:r.started||!!r.countdown}))
  function broadcast(r,msg,skip){for(const peer of r.people)if(peer!==skip)send(peer,msg)}
  function cancelCountdown(r){
    if(!r.countdown)return
    clearInterval(r.clock);r.clock=null;r.countdown=0
    refresh()
  }
  function state(r){
    if(r.countdown&&[...r.people].some(p=>!p.ready))cancelCountdown(r)
    if(r.winner&&r.stats&&!r.results){
      r.results=[...r.stats.values()].map(({id,name,team,enemies,np,items})=>({
        id,name,team,enemies,np,items:[...items].map(([key,count])=>({key,count}))
      }))
    }
    for(const peer of r.people)send(peer,{type:'state',room:r.name,mode:r.mode,revision:r.revision,round:r.round,abilitySync:true,coopRounds:true,countdown:r.countdown||0,started:r.started,rules:r.rules,winner:r.winner,finish:r.finish,results:r.results,
      starterSlot:peer.starterSlot,host:peer===r.host,id:peer.id,players:[...r.people].map(w=>({name:w.nick,userId:w.id,offline:!!w.offline,ready:w.ready,seed:w.seed,team:w.team,out:!!w.out}))})
  }
  function returnToLobby(p,kicked=false){
    clearTimeout(p.expiry)
    Object.assign(p,{ticket:null,room:null,id:randomUUID(),team:undefined,ready:false,seed:null,out:false,wands:undefined,perks:undefined,
      share:false,receive:false,watch:null,clipLeft:0,clipUntil:0,gift:null,gifts:false,captureState:null,supportsRounds:false})
    send(p,{type:'roomClosed',kicked})
  }
  function standings(r,winner){
    if(r.started&&r.mode==='Nemesis'&&!r.winner){
      const alive=new Set([...r.people].filter(p=>!p.out).map(p=>r.rules.teams?p.team:p.id))
      r.winner=winner||(alive.size===1&&r.stats.size>1?[...alive][0]:!alive.size?'draw':undefined)
    }
    state(r)
  }
  // Keep one fixed-value transfer per sender. The wallet lives in Noita.
  function gift(r,w,m){
    const valid=(a,b)=>r.mode==='Nemesis'&&r.started&&r.rules.teams&&!r.winner&&a!==b&&
      a.ready&&b?.ready&&a.gifts&&b.gifts&&!a.out&&!b.out&&a.team&&a.team===b.team&&r.people.has(b)
    const reply=(p,action,id,name)=>send(p,{type:'gift',action,id,name,round:r.round})
    if(m.action==='request'){
      const target=[...r.people].find(p=>p.id===m.target)
      if(w.gift||!valid(w,target)||Date.now()-w.lastGift<800)return reply(w,'blocked')
      w.lastGift=Date.now()
      w.gift={target,id:randomUUID(),stage:'debit'}
      reply(w,'debit',w.gift.id,target.nick)
      return
    }
    if(typeof m.id!=='string')return
    const sender=[...r.people].find(p=>p.gift?.id===m.id)
    if(!sender)return
    const g=sender.gift
    if(g.stage==='debit'&&w===sender&&m.action==='debited'){
      if(m.ok!==true){sender.gift=null;return}
      if(!valid(sender,g.target)){sender.gift=null;return reply(sender,'refund',g.id)}
      g.stage='credit'
      reply(g.target,'credit',g.id,sender.nick)
    }else if(g.stage==='credit'&&w===g.target&&m.action==='credited'){
      sender.gift=null
      reply(sender,m.ok===true?'sent':'refund',g.id,w.nick)
    }
  }
  // A shop position is shared by all teams, but not by different worlds or rounds.
  function slot(p){
    if(!p||![0,1].includes(p.ng)||![p.x,p.y].every(v=>Number.isInteger(v)&&finite(v)))return
    return p.ng+':'+p.x+':'+p.y
  }
  function claim(r,w,m){
    if(!r.started||r.mode!=='Nemesis'||m.round!==r.round||!w.ready)return
    if(m.type==='abilitySync'){
      const used=[...r.taken.values()]
      for(let i=0;i<used.length;i+=32)send(w,{type:'abilityTaken',round:r.round,slots:used.slice(i,i+32)})
      return
    }
    const key=slot(m)
    if(!key||!Number.isSafeInteger(m.request)||!str(m.ability,64)||!m.ability)return
    const {x,y,ng,request,ability}=m
    const used=r.taken.has(key)
    const allowed=!used&&!r.winner&&!w.out&&r.taken.size<1024&&
      ![...r.people].some(p=>p.claim?.until>Date.now()&&(p===w||p.claim.key===key))
    if(allowed)w.claim={key,request,ability,until:Date.now()+8000}
    send(w,{type:'abilityPermit',round:r.round,x,y,ng,request,allowed,used})
  }
  function depart(r,p){
    if(rooms.get(r.name)!==r||!r.people.has(p))return
    cancelCountdown(r)
    clearTimeout(p.expiry)
    if(!r.people.delete(p))return
    p.room=null;p.ticket=null
    for(const peer of r.people)if(peer.gift?.target===p)peer.gift=null
    if(r.host===p){
      rooms.delete(r.name)
      for(const peer of r.people)returnToLobby(peer)
      r.people.clear()
    }else standings(r)
    refresh()
  }
  function replaceSeat(r,old,next){
    r.people=new Set([...r.people].map(p=>p===old?next:p))
    if(r.host===old)r.host=next
    for(const p of r.people)if(p.gift?.target===old&&p.gift.stage==='credit'){
      p.gift=null
      send(p,{type:'notice',message:'送金中に相手が切断しました。残高をご確認ください。'})
    }
    old.room=null
  }
  function identity(p){
    const {id,nick,team,out,ticket,room,supportsRounds,lastGift,starterSlot,waitingResume}=p
    return {id,nick,team,out,ticket,room,supportsRounds,lastGift,starterSlot,waitingResume,ready:false}
  }
  function reserveWaiting(p){
    if(!p.waitingResume)return
    p.ticket=randomUUID()
    send(p,{type:'waitingTicket',room:p.room.name,ticket:p.ticket})
  }
  function snapshot(w){
    send(w,{type:'rooms',rooms:list(),appHeartbeat:true,resumeSupported:true,teleportRules:true,starterRules:true,relayId:w.relayId,relayVersion:RELAY_VERSION})
  }
  function refresh(){for(const w of hub.clients)if(!w.room)snapshot(w)}
  function disconnect(w,code){
    const r=w.room
    if(!r||!r.people.has(w))return
    if(code===4001||!w.ticket)return depart(r,w)
    const solo=r.started&&r.host===w&&r.people.size===1
    const delay=solo?Math.min(graceMs,60000):r.started?graceMs:Math.min(graceMs,90000)
    const seat={...identity(w),offline:true,readyState:3,until:Date.now()+delay}
    replaceSeat(r,w,seat)
    seat.expiry=setTimeout(()=>depart(r,seat),delay)
    seat.expiry.unref()
    state(r)
    if(r.host===seat)refresh()
  }
  // Reconcile the room registry independently of socket close events.
  function sweep(){
    for(const r of rooms.values())for(const p of [...r.people]){
      if(p.offline){
        if(p.until<=Date.now())depart(r,p)
      }else if(p.readyState!==1||!hub.clients.has(p)||p.staleClient()){
        p.timeout=true
        disconnect(p)
        p.terminate()
      }
    }
  }
  const cleanup=setInterval(sweep,5000)
  cleanup.unref()
  const timer=setInterval(()=>{for(const w of hub.clients){
    if(w.gift&&Date.now()-w.lastGift>15000){
      w.gift=null
      send(w,{type:'notice',message:'送金結果を確認できません。相手の残高を確認してください。'})
    }
    if(w.readyState!==1)continue
    // A proxy can still answer ping after the Ember process is gone.
    if(!w.alive||w.staleClient()){w.timeout=true;w.terminate();continue}
    w.alive=false;w.ping()
  }},25000)
  server.on('close',()=>{clearInterval(timer);clearInterval(cleanup)})
  hub.on('connection',(w,req)=>{
    if(req.headers.origin||hub.clients.size>128)return w.close(1008,req.headers.origin?'origin':'capacity')
    w.alive=true;w.on('pong',()=>w.alive=true)
    w.on('error',e=>{w.failure=e.code||'socket';w.terminate()})
    w.relayId=randomUUID()
    w.id=randomUUID();w.ready=false
    const error=message=>send(w,{type:'error',message})
    sweep()
    snapshot(w)
    // Older clients omit the version but can already display notices.
    const notice=updateNotice(new URLSearchParams(req.url.split('?')[1]).get('emberVersion'))
    if(notice)send(w,notice)
    // Allow two seconds of accumulated input after short stalls, still 60/s sustained.
    let time=performance.now(),tokens=120,lastInput=Date.now(),peak=0
    w.staleClient=()=>!!(w.waitingResume||w.appPulse)&&Date.now()-lastInput>65000
    w.on('message',buf=>{
      if(w.readyState!==1)return
      const now=performance.now()
      tokens=Math.min(120,tokens+(now-time)*0.06)
      time=now
      if(tokens<1)return w.close(1008,'rate limit')
      tokens--
      peak=Math.max(peak,Math.ceil(120-tokens))
      lastInput=Date.now()
      w.alive=true
      let m
      try{m=JSON.parse(buf)}catch{return}
      if(!m)return
      if(m.type==='heartbeat'){
        w.appPulse=true
        w.alive=true
        return send(w,{type:'heartbeat'})
      }
      let r=w.room
      if(!r){
        if(m.type==='listRooms')return snapshot(w)
        if(m.type==='create'||m.type==='join'||m.type==='resume')sweep()
        if(m.type==='resume'){
          const room=rooms.get(m.room)
          const seat=room&&typeof m.ticket==='string'&&m.ticket.length===36&&
            [...room.people].find(p=>p.ticket===m.ticket)
          if(!seat)return send(w,{type:'resumeFailed'})
          if(!seat.offline){
            if(seat.staleClient()){seat.timeout=true;seat.terminate()}
            return send(w,{type:'resumeBusy'})
          }
          clearTimeout(seat.expiry)
          const hidden=seat===room.host
          Object.assign(w,identity(seat))
          replaceSeat(room,seat,w)
          state(room)
          if(hidden)refresh()
          return
        }
        if(!['create','join'].includes(m.type)||!str(m.name,24)||!m.name.trim()||!str(m.room,32)||!m.room.trim()||!str(m.password,64))return error('名前・部屋名・パスワードを確認してください')
        r=rooms.get(m.room)
        if(r?.host.offline)return error('切断したホストの復帰待ちです。あと約'+Math.max(1,Math.ceil((r.host.until-Date.now())/1000))+'秒で復帰しなければ同じ部屋名を使えます。')
        if(m.type==='create'){
          if(r)return error('同名の部屋があります')
          if(m.mode==='NAP')m.mode='Nemesis'
          if(!['Together','Nemesis'].includes(m.mode))return error('モードを選択してください')
          const seed=newSeed(m.rules?.seed)
          if(!validSeed(seed))return error('シードは 1 ～ 4294967295 の整数にしてください')
          r={name:m.room,mode:m.mode,host:w,people:new Set(),started:false,password:m.password,round:1,revision:0}
          r.rules=roomRules(r.mode,m.rules,seed)
          if(m.rules?.gold!=null&&m.rules.gold!==r.rules.gold)return error('初期ゴールドの範囲外です')
          if(r.mode==='Together')r.bank={items:new Map(),gold:0,bytes:0}
          rooms.set(m.room,r)
        }
        if(!r||r.password!==m.password)return error('部屋名またはパスワードが違います')
        if(r.round>1&&!m.supportsRounds)return error('連戦中の部屋にはEmber 0.14以降で参加してください')
        if(r.countdown)return error('カウントダウン中は入室できません')
        if(r.started)return error('プレイ中は入室できません。次のランの待機中に参加してください')
        if(r.people.size>=8)return error('満員です')
        if([...r.people].some(v=>v.nick===m.name))return error('別のプレイヤー名を選んでください')
        if(r.rules.teams){
          const size=color=>[...r.people].filter(p=>p.team===color).length
          w.team=colors.slice(0,r.teamCount||3).sort((a,b)=>size(a)-size(b))[0]
        }
        w.claim=null;w.ng=0
        w.room=r;w.nick=m.name;r.people.add(w)
        w.waitingResume=m.waitingResume===true
        reserveWaiting(w);state(r);refresh();return
      }
      if(m.type==='abilitySync'||m.type==='abilityClaim')return claim(r,w,m)
      if(m.type==='leave'){depart(r,w);return}
      if(r.countdown&&['kick','updateRules','disableGold','switchTeam','assignTeam','shuffleTeams','start'].includes(m.type))
        return error('カウントダウン中は操作できません')
      if(m.type==='kick'||m.type==='updateRules'){
        if(w!==r.host)return error('ホスト専用の操作です')
        if(m.round!==r.round)return error('ランが変わりました')
        const people=[...r.people]
        if(m.type==='kick'){
          const target=people.find(p=>p.id===m.userId)
          if(!target||target===w)return error('他の参加者を選択してください')
          if(target.gift||people.some(p=>p.gift?.target===target))return error('送金完了後に再試行してください')
          r.people.delete(target)
          returnToLobby(target,true)
          standings(r);refresh();return
        }
        if(r.started||m.revision!==r.revision)return error('待機中の最新の設定を開いてください')
        if(!m.rules||typeof m.rules!=='object'||Array.isArray(m.rules))return error('設定が無効です')
        const input={...r.rules,...m.rules}
        const rules=roomRules(r.mode,input,newSeed(input.seed))
        if(!validSeed(rules.seed)||rules.gold!==input.gold)return error('初期ゴールドまたはシードが無効です')
        if(rules.teams!==r.rules.teams){
          r.teamCount=2
          if(rules.teams)distribute(r.people,2)
          else for(const p of people)p.team=undefined
        }
        r.rules=rules;r.revision++
        for(const p of people)p.ready=false
        state(r);refresh();return
      }
      if(m.type==='nextRound'){
        if(w!==r.host)return error('次のラン・試合を準備できるのはホストだけです')
        if(!r.started||m.round!==r.round)return error('この操作は現在のプレイ中のみ有効です')
        if([...r.people].some(p=>!p.supportsRounds))return error('全員のEmberを0.14以降に更新してください')
        if([...r.people].some(p=>p.gift))return error('送金処理中です。完了後に再試行してください')
        const old=r.rules.seed
        do{r.rules.seed=newSeed()}while(r.rules.seed===old)
        for(const p of r.people){
          if(p.offline){clearTimeout(p.expiry);r.people.delete(p);continue}
          p.ticket=null
          reserveWaiting(p)
        }
        r.round++;r.revision=0;r.taken=null
        r.started=false
        r.winner=undefined; r.finish=undefined; r.stats=r.results=undefined
        if(r.mode==='Together')r.bank={items:new Map(),gold:0,bytes:0}
        for(const p of r.people){
          Object.assign(p,{claim:null,ng:0,ready:false,seed:null,out:false,wands:undefined,perks:undefined,share:false,receive:false,
            captureState:null,watch:null,watchUntil:0,clipLeft:0,clipUntil:0,lastReplay:0,lastLive:0})
        }
        state(r);refresh();return
      }
      if(['switchTeam','assignTeam','shuffleTeams'].includes(m.type)){
        if(w!==r.host)return error('チームを変更できるのはホストだけです')
        if(r.started||!r.rules.teams)return error('チーム戦の開始前にのみ変更できます')
        if(m.type==='shuffleTeams'){
          if(![2,3].includes(m.count)||m.count>r.people.size)return error('チーム数以上の参加者が必要です')
          r.teamCount=m.count
          distribute(r.people,m.count)
        }else{
          const target=[...r.people].find(p=>p.id===m.userId)
          if(!target||!colors.includes(m.team))return error('参加者とチームを指定してください')
          target.team=m.team
          if(m.team==='Green')r.teamCount=3
        }
        state(r);return
      }
      if(m.type==='disableGold'&&r.host===w&&!r.started&&r.rules.gold){
        r.rules.gold=0;state(r)
      }
      if(m.type==='ready'){
        if(r.revision&&m.revision==null)return error('設定変更後の参加にはEmber 0.21以降が必要です')
        if((m.revision??0)!==r.revision)return
        if(m.round===r.round)w.supportsRounds=true
        else if(Number.isInteger(m.round)&&m.round<r.round)return
        else if(r.round>1)return error('次の試合にはEmber 0.14以降が必要です')
        const seed=Number.isSafeInteger(m.seed)?m.seed:null
        if(r.rules.starterPerks&&m.value===true&&m.starterReady!==true){
          if(w.ready){w.ready=false;state(r)}
          return error('スターターパークには Ember 0.25.0 以降と対応MODが必要です')
        }
        if(r.mode==='Nemesis'&&m.value===true&&m.noTeleport!==r.rules.noTeleport){
          if(w.ready){w.ready=false;state(r)}
          return error('テレポート設定が一致しません。Emberと統合MODを0.15に更新し、新規ゲームを開始してください')
        }
        if(r.mode==='Nemesis'&&m.value===true&&m.nap!==true){
          if(w.ready){w.ready=false;state(r)}
          return error('NAP が必要です。Ember 0.9 で入室して新規ゲームを開始してください')
        }
        if((r.rules.teams||r.rules.explore)&&m.value===true&&m.plus!==5){
          if(w.ready){w.ready=false;state(r)}
          return error('全員の Ember と Noita Together を統合版 0.8 に更新してください')
        }
        const ready=m.value===true&&r.rules.seed===seed
        w.canResume=m.canResume===true
        w.gifts=ready&&m.gifts===true
        if(w.ready!==ready||w.seed!==seed){w.ready=ready;w.seed=seed;state(r)}
      }
      if(m.type==='start'&&w!==r.host)return error('ホストのみ開始できます')
      if(m.type==='start'&&w===r.host&&!r.started){
        if(r.rules.teams&&new Set([...r.people].map(p=>p.team)).size<2)return error('2チーム以上に分けてください')
        if([...r.people].some(v=>!v.ready))return error('全員のMOD接続を待ってください')
        r.countdown=3
        state(r);refresh()
        r.clock=setInterval(()=>{
          if([...r.people].some(p=>!p.ready||p.readyState!==1)){
            cancelCountdown(r);state(r);return
          }
          if(--r.countdown>0){state(r);return}
          clearInterval(r.clock);r.clock=null
          if(r.mode==='Nemesis')r.stats=new Map([...r.people].map(p=>[p.id,{
            id:p.id,name:p.nick,team:p.team,np:0,enemies:0,items:new Map()
          }]))
          r.taken=new Map()
          r.started=true
          let slot=0
          for(const p of r.people){
            p.starterSlot=r.rules.starterPerks?slot++:undefined
            p.ticket=null
            if(!p.canResume)continue
            p.ticket=randomUUID()
            send(p,{type:'resumeTicket',room:r.name,ticket:p.ticket})
          }
          state(r);refresh()
        },secondMs)
        return
      }
      if(m.type==='chat'&&str(m.message,180)&&m.message.trim())broadcast(r,{type:'chat',name:w.nick,message:m.message})
      if(m.type==='gift'&&m.round===r.round)return gift(r,w,m)
      relay(r,w,m,send)
      if(m.type==='wands'&&r.started&&w.ready){
        const data=wandList(m.data)
        if(data){w.wands=data;w.perks=perkIds(m.perks)}
        return
      }
      if(m.type==='inspect'&&r.started&&w.ready){
        const target=[...r.people].find(p=>p.id===m.id)
        if(!target||target===w)return
        const allowed=r.mode==='Together'||w.out||(r.rules.teams&&w.team&&w.team===target.team)
        send(w,{type:'inspection',id:target.id,denied:!allowed,data:allowed?target.wands:undefined,perks:allowed?target.perks:undefined})
        return
      }
      if(m.type==='earned'&&r.started&&w.ready&&r.stats&&!r.winner&&!w.out&&m.round===r.round){
        const row=r.stats.get(w.id)
        if(Number.isSafeInteger(m.np)&&m.np>=0&&m.np<=2147483647)row.np=Math.max(row.np,m.np)
        return
      }
      if(m.type==='game'&&r.started&&w.ready){
        if(r.bank)bank(r,w,m,send)
        const data=sanitize(m,w.id,r.mode,r.rules)
        if(!data)return
        if(r.mode==='Nemesis'&&!w.out&&!r.winner&&data.event==='PlayerUpdate'&&data.payload.ng>=2){
          r.finish={id:w.id,name:w.nick,team:w.team}
          r.winner=r.rules.teams?w.team:w.id
          state(r)
        }
        if(r.mode==='Nemesis'){
          if(data.event==='PlayerUpdate'&&data.payload.ng!=null)w.ng=data.payload.ng
          if(data.event==='PlayerDeath'){
            if(w.out)return
            if(!data.payload.isWin)w.out=true
            if(!r.rules.teams)broadcast(r,{type:'game',...data},w)
            standings(r,data.payload.isWin?(r.rules.teams?w.team:w.id):undefined)
            return
          }
          if(data.event==='PlayerUpdate'&&w.out){data.payload.curHp=0;data.payload.stock=0}
          if(data.event==='CustomModEvent'){
            if(w.out||r.winner)return
            const row=r.stats.get(w.id)
            if(data.payload.name==='NemesisEnemy')row.enemies++
            if(data.payload.name==='NemesisAbility'){
              const key=data.payload.ability
              if(!/^[A-Za-z0-9_-]{1,64}$/.test(key))return
              const {x,y,ng=w.ng||0}=data.payload
              const position=slot({x,y,ng})
              if(m.payload.request!=null){
                const lease=w.claim
                if(!lease||m.round!==r.round||lease.key!==position||lease.until<Date.now()||
                    lease.request!==m.payload.request||lease.ability!==key)return
                w.claim=null
              }else if(position&&[...r.people].some(p=>p.claim?.key===position&&p.claim.until>Date.now()))return
              if(position){
                if(r.taken.has(position)||r.taken.size>=1024)return
                const item={x,y,ng}
                data.payload.ng=ng
                r.taken.set(position,item)
                broadcast(r,{type:'abilityTaken',round:r.round,slots:[item]})
              }
              if(row.items.has(key)||row.items.size<64)row.items.set(key,(row.items.get(key)||0)+1)
              // A badge carries no coordinates and cannot execute an attack.
              broadcast(r,{type:'abilityBadge',id:w.id,key},w)
            }
            delete data.payload.team
            const attack=['NemesisEnemy','NemesisAbility'].includes(data.payload.name)
            for(const peer of r.people){
              if(peer===w||peer.out||(attack&&w.team&&peer.team===w.team))continue
              send(peer,{type:'game',...data})
            }
            return
          }
        }
        broadcast(r,{type:'game',...data},w)
      }
    })
    w.on('close',code=>{
      const r=w.room
      if(r||w.failure||w.timeout||code===1008||code===4009)
        console.log(JSON.stringify({at:new Date().toISOString(),relayId:w.relayId,code,
          cause:w.timeout?'heartbeat timeout':w.failure||(code===4009?'send backlog':code===1008?'rate limit':'closed'),
          idleMs:Date.now()-lastInput,peakTokensUsed:peak,started:r?.started,people:r?.people.size}))
      disconnect(w,code)
    })
  })
  return server.listen(port,host)
}
module.exports={lobby,game,send,sanitize,roomRules,validSeed,newSeed,distribute,wandList,perkIds,VERSION,updateNotice}
if(require.main===module)lobby(Number(process.env.PORT||8080),process.env.HOST||'127.0.0.1')

