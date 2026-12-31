const enc=s=>new TextEncoder().encode(s);
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
async function sign(raw,msg){
 const k=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return crypto.subtle.sign('HMAC',k,enc(msg));
}
async function receive(code,host,report=false){
 if(!/^[a-f0-9]{32}$/.test(code)) throw Error('32文字のペアリングコードを入力してください。');
 const raw=Uint8Array.from(code.match(/../g),x=>parseInt(x,16));
 const nonce=hex(crypto.getRandomValues(new Uint8Array(24)));
 const proof=hex(await sign(await sign(raw,'tb-sync-1/request'),nonce));
 const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),9000);
 try{
  const r=await fetch('http://'+host+':49638/v1',{headers:{'X-TB-Auth':proof,'X-TB-Challenge':nonce,...(report?{'X-TB-Report':'1'}:{})},
    cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal});
  if(!r.ok)throw Error(r.status===403?'ペアリングコードを確認してください。':'親機のルールを読み取れません。');
  const data=new Uint8Array(await r.arrayBuffer());
  if(data.length<30||data.length>4194304)throw Error('受信サイズが不正です。');
  const key=await crypto.subtle.importKey('raw',await sign(raw,'tb-sync-1/response'),'AES-GCM',false,['decrypt']);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:enc(nonce)},key,data.slice(12));
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain));
 }finally{clearTimeout(timer)}
}
const store=browser.storage.local, pub=browser.publisher;
const newCode=()=>hex(crypto.getRandomValues(new Uint8Array(16)));
function validHost(ip){
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) &&
    ip.split('.').length===4 && ip.split('.').every(x=>/^(0|[1-9]\d{0,2})$/.test(x)&&Number(x)<256);
}
async function identity(){
  const {deviceId,deviceName}=await store.get(['deviceId','deviceName']);
  const id=deviceId||newCode();
  if(!deviceId)await store.set({deviceId:id});
  const {os}=await browser.runtime.getPlatformInfo();
  const platform={mac:'Mac',linux:'Linux',win:'Windows'}[os]||'端末';
  return {id,name:deviceName||platform+' · '+id.slice(0,6)};
}
async function acknowledge(settings,ticket,ok){
  if(!/^[0-9a-f]{48}$/.test(ticket))throw Error('invalid ticket');
  const {id,name}=await identity();
  const version=browser.runtime.getManifest().version;
  const raw=Uint8Array.from(settings.code.match(/../g),x=>parseInt(x,16));
  const key=await crypto.subtle.importKey('raw',await sign(raw,'tb-sync-1/report'),'AES-GCM',false,['encrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const body=enc(JSON.stringify({id,name,version,ok}));
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc(ticket)},key,body);
  const r=await fetch('http://'+settings.host+':49638/v1/result',{
    headers:{'X-TB-Ticket':ticket,'X-TB-Result':hex(iv)+hex(cipher)},
    cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!r.ok)throw Error('report rejected');
}
// Multiple clients can report simultaneously. Serialize read-modify-write operations.
let reports=Promise.resolve();
pub.onReport.addListener(json=>{
  const row=JSON.parse(json);
  reports=reports.catch(()=>{}).then(async()=>{
    const {settings,devices=[]}=await store.get(['settings','devices']);
    if(settings?.role!=='parent'||settings.account!==row.account)return;
    const previous=devices.find(d=>d.id===row.id&&d.account===row.account);
    if(previous&&previous.seen>row.seen)return;
    row.success=row.ok?row.seen:previous?.success||null;
    const rest=devices.filter(d=>d.id!==row.id||d.account!==row.account);
    await store.set({devices:[row,...rest].slice(0,256)});
  });
  return reports;
});
async function readSettings(){
  const s=await store.get(['settings','old','code']);
  if(s.settings)return s.settings;
  // v1.1 used this extension ID. Preserve its code and managed rule list.
  if(s.code){
    const settings={role:'child',host:'192.168.1.10',code:s.code};
    await store.set({settings});
    await store.remove('code');
    return settings;
  }
  return {role:'off'};
}
async function run(message={}){
  const current=await readSettings();
  let next=current;
  if(message.save){
    const {role,host,account}=message;
    if(!['parent','child','off'].includes(role))throw Error('役割を選択してください。');
    if(role==='off'){
      await pub.stop();
      await store.set({settings:{...current,role:'off'}});
      return '停止中';
    }
    if(!validHost(host))throw Error('親機のプライベート IPv4 アドレスを入力してください。');
    const code=message.code||current.code||(role==='parent'?newCode():'');
    if(!/^[0-9a-f]{32}$/.test(code))throw Error('ペアリングコードは半角 32 文字（0〜9、a〜f）です。');
    next={role,host,code};
    if(role==='child'&&typeof message.deviceName==='string'&&
      (message.deviceName.length>40||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(message.deviceName)))
      throw Error('子機名は制御文字を含まない40文字以内にしてください。');
    if(role==='parent'){
      const server=(await pub.accounts()).find(s=>s.key===account);
      if(!server)throw Error('配信元を選んでください。');
      Object.assign(next,{account,uri:server.uri});
    }
  }
  if(next.role==='off'){await pub.stop();return '停止中'}
  if(await pub.previousActive()){
    await pub.stop();
    throw Error('旧版「振り分け同期・親機」を無効にしてから再度お試しください。');
  }
  if(message.save){
    await pub.stop();
    const change={settings:next};
    if(next.role==='child'&&typeof message.deviceName==='string')change.deviceName=message.deviceName.trim();
    await store.set(change);
  }
  if(next.role==='parent')return pub.start(JSON.stringify(next));
  await pub.stop();
  if(next.role!=='child'||!validHost(next.host))throw Error('役割と接続先を確認してください。');
  if(!await browser.permissions.contains({origins:['http://'+next.host+'/*']}))
    throw Error('設定画面で子機の接続先を許可してください。');
  const reply=await receive(next.code,next.host,true);
  const {blocks,ticket}=Array.isArray(reply)?{blocks:reply}:reply;
  const {old=[]}=await store.get('old');
  let ok=false, msg;
  try{
    msg=await browser.lanFilters.apply(JSON.stringify({old,blocks}));
    if(msg.startsWith('OK:')){
      if(JSON.stringify(old)!==JSON.stringify(blocks))await store.set({old:blocks});
      ok=true;
      msg='同期済み　'+msg.slice(3);
    }
  }catch(e){msg='同期を保留しました。'+e.message}
  if(ticket){
    try{await acknowledge(next,ticket,ok)}
    catch{msg+='（親機への結果報告に失敗）'}
  }
  return msg;
}
// Serialize role changes with automatic ticks, including any in-flight fetch.
let queue=Promise.resolve();
function schedule(message){
  queue=queue.then(async()=>{
    let status;
    try{status=await run(message)}
    catch(e){status='要確認　'+e.message}
    await store.set({status,checked:Date.now()});
    return status;
  }).catch(e=>'保存エラー　'+e.message);
  return queue;
}
browser.runtime.onMessage.addListener(m=>m.identity?identity():schedule(m));
browser.alarms.onAlarm.addListener(a=>{if(a.name==='sync')schedule()});
browser.alarms.create('sync',{periodInMinutes:1});
browser.runtime.onInstalled.addListener(d=>{if(d.reason==='install')browser.runtime.openOptionsPage()});
schedule();
