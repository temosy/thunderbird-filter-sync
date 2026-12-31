const enc=s=>new TextEncoder().encode(s);
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
async function sign(raw,msg){
 const k=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return crypto.subtle.sign('HMAC',k,enc(msg));
}
async function receive(code,host){
 if(!/^[a-f0-9]{32}$/.test(code)) throw Error('32文字のペアリングコードを入力してください。');
 const raw=Uint8Array.from(code.match(/../g),x=>parseInt(x,16));
 const nonce=hex(crypto.getRandomValues(new Uint8Array(24)));
 const proof=hex(await sign(await sign(raw,'tb-sync-1/request'),nonce));
 const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),9000);
 try{
  const r=await fetch('http://'+host+':49638/v1',{headers:{'X-TB-Auth':proof,'X-TB-Challenge':nonce},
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
    await store.set({settings:next});
  }
  if(next.role==='parent')return pub.start(JSON.stringify(next));
  await pub.stop();
  if(next.role!=='child'||!validHost(next.host))throw Error('役割と接続先を確認してください。');
  if(!await browser.permissions.contains({origins:['http://'+next.host+'/*']}))
    throw Error('設定画面で子機の接続先を許可してください。');
  const blocks=await receive(next.code,next.host);
  const {old=[]}=await store.get('old');
  const msg=await browser.lanFilters.apply(JSON.stringify({old,blocks}));
  if(!msg.startsWith('OK:'))return msg;
  if(JSON.stringify(old)!==JSON.stringify(blocks))await store.set({old:blocks});
  return '同期済み　'+msg.slice(3);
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
browser.runtime.onMessage.addListener(m=>schedule(m));
browser.alarms.onAlarm.addListener(a=>{if(a.name==='sync')schedule()});
browser.alarms.create('sync',{periodInMinutes:1});
browser.runtime.onInstalled.addListener(d=>{if(d.reason==='install')browser.runtime.openOptionsPage()});
schedule();
