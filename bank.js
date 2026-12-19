// The relay stores raw deposits. Both ends validate before producing Lua items.
const {randomUUID}=require('node:crypto')
const int=n=>Number.isSafeInteger(n)&&n>=0&&n<=2147483647
function requireValue(ok){if(!ok)throw Error('送信データの形式が未対応です')}
function array(a){
  if(a&&typeof a==='object'&&!Object.keys(a).length)return []
  requireValue(Array.isArray(a)&&a.length<=512)
  return a
}
const asset=s=>typeof s==='string'&&/^data\/[\w/-]+\.(png|xml)$/.test(s)
function item({kind,value:v,id,sentBy}){
  requireValue(typeof id==='string'&&typeof sentBy==='string')
  const base={id,sentBy}
  const spell=(s,key)=>{
    requireValue(typeof s.id==='string'&&/^[\w.-]{1,128}$/.test(s.id)&&Number.isSafeInteger(s.usesRemaining??-1))
    return {id:key,sentBy,gameId:s.id,usesRemaining:s.usesRemaining??-1}
  }
  if(kind==='spells')return spell(v,id)
  if(kind==='wands'){
    const stats={}
    for(const [k,val] of Object.entries(v.stats)){
      const key=k.replace(/_([a-z])/g,(_,c)=>c.toUpperCase())
      if(['named','shuffleDeckWhenEmpty'].includes(key))stats[key]=!!val
      else if(key==='uiName'&&typeof val==='string')stats.uiName=val
      else if(key==='sprite'&&asset(val))stats.sprite=val
      else if(/^(manaMax|manaChargeSpeed|reloadTime|actionsPerRound|deckCapacity|spreadDegrees|speedMultiplier|fireRateWait|gripX|gripY|tipX|tipY)$/.test(key)&&Number.isFinite(val))stats[key]=val
    }
    requireValue(stats.sprite&&int(stats.deckCapacity)&&stats.deckCapacity<=512)
    return {...base,stats,deck:array(v.deck??[]).map((s,i)=>spell(s,id+'d'+i)),
      alwaysCast:array(v.always_cast??[]).map((s,i)=>spell(s,id+'a'+i))}
  }
  if(kind==='flasks'){
    const c=v.color
    requireValue(Number.isFinite(c))
    const content=array(v.content).map(({id,amount})=>{
      requireValue(int(id)&&int(amount))
      return {id,amount}
    })
    return {...base,isChest:!!v.isChest,content,color:{r:(c&255)/193,g:((c>>8)&255)/193.5,b:((c>>16)&255)/193}}
  }
  requireValue(kind==='objects'&&typeof v.path==='string'&&/^data\/entities\/items\/pickup\/[\w/-]+\.xml$/.test(v.path)&&asset(v.sprite))
  return {...base,path:v.path,sprite:v.sprite}
}
function bank(r,w,{event,payload:p},send){
  const b=r.bank
  const reply=(to,event,payload)=>send(to,{type:'bank',event,payload})
  const all=(event,data)=>{for(const peer of r.people)if(peer.ready)reply(peer,event,{...data,userId:w.id})}
  if(event==='ReadBank'){
    reply(w,'ItemBank',{items:[],gold:b.gold})
    for(const entry of b.items.values())reply(w,'UserAddItems',{items:[entry]})
  }else if(event==='SendItems'){
    try{
      const kind=['spells','wands','flasks','objects'].find(k=>Array.isArray(p[k]))
      const entries=array(p[kind]).map(value=>({kind,value,id:randomUUID(),sentBy:w.id}))
      requireValue(entries.length>0)
      entries.forEach(item)
      const size=Buffer.byteLength(JSON.stringify(entries))
      if(size>62000||b.bytes+size>180000||b.items.size+entries.length>512)throw Error('共有倉庫の容量を超えました')
      for(const entry of entries){b.items.set(entry.id,entry);b.bytes+=Buffer.byteLength(JSON.stringify(entry))}
      all('UserAddItems',{items:entries})
    }catch(e){send(w,{type:'error',message:'預け入れ失敗。'+e.message})}
  }else if(event==='PlayerTake'){
    const entry=b.items.get(p?.id)
    if(!entry)return reply(w,'UserTakeFailed',{})
    b.items.delete(entry.id)
    b.bytes-=Buffer.byteLength(JSON.stringify(entry))
    all('UserTakeSuccess',{id:entry.id})
  }else if(event==='SendGold'||event==='TakeGold'){
    const amount=p?.amount
    const deposit=event==='SendGold'
    if(!int(amount)||!amount||!int(b.gold+(deposit?amount:-amount))){
      if(deposit)return send(w,{type:'error',message:'入金額が範囲外です'})
      return reply(w,'UserTakeGoldFailed',{})
    }
    b.gold+=deposit?amount:-amount
    all(deposit?'UserAddGold':'UserTakeGoldSuccess',{amount})
  }
}
function unpack({event,payload:p},id){
  if(event==='ItemBank'&&int(p.gold))return {event,payload:{items:[],gold:p.gold}}
  if(event==='UserAddItems')return {event,payload:{items:array(p.items).map(item),userId:p.userId}}
  if(['UserTakeFailed','UserTakeGoldFailed'].includes(event))return {event,payload:{}}
  const payload={me:p.userId===id,userId:p.userId}
  if(event==='UserTakeSuccess'&&typeof p.id==='string')return {event,payload:{...payload,id:p.id}}
  if(['UserAddGold','UserTakeGoldSuccess'].includes(event)&&int(p.amount))return {event,payload:{...payload,amount:p.amount}}
}
module.exports={bank,unpack}
