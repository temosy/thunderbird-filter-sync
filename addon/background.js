const enc=s=>new TextEncoder().encode(s);
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
async function sign(raw,msg){
 const k=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return crypto.subtle.sign('HMAC',k,enc(msg));
}
async function receive(code){
 if(!/^[a-f0-9]{32}$/.test(code)) throw Error('32文字のペアリングコードを入力してください。');
 const raw=Uint8Array.from(code.match(/../g),x=>parseInt(x,16));
 const nonce=hex(crypto.getRandomValues(new Uint8Array(24)));
 const proof=hex(await sign(await sign(raw,'tb-sync-1/request'),nonce));
 const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),9000);
 try{
  const r=await fetch('http://192.168.1.10:49638/v1',{headers:{'X-TB-Auth':proof,'X-TB-Challenge':nonce},
    cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal});
  if(!r.ok)throw Error(r.status===403?'ペアリングコードを確認してください。':'親機のルールを読み取れません。');
  const data=new Uint8Array(await r.arrayBuffer());
  if(data.length<30||data.length>4194304)throw Error('受信サイズが不正です。');
  const key=await crypto.subtle.importKey('raw',await sign(raw,'tb-sync-1/response'),'AES-GCM',false,['decrypt']);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:enc(nonce)},key,data.slice(12));
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain));
 }finally{clearTimeout(timer)}
}
let running=false;
async function sync(input){
 if(running)return '同期中です。少し待ってください。';
 running=true;
 let result;
 try{
  const {code,old=[]}=await browser.storage.local.get(['code','old']);
  if(!input&&!code)return 'ペアリングコードを入力してください。';
  const blocks=await receive(input||code);
  if(input)await browser.storage.local.set({code:input});
  const msg=await browser.lanFilters.apply(JSON.stringify({old,blocks}));
  if(msg.startsWith('OK:')){
   if(JSON.stringify(old)!==JSON.stringify(blocks))await browser.storage.local.set({old:blocks});
   result='同期済み　'+msg.slice(3);
  }else result=msg;
 }catch(e){result='同期を保留しました。'+e.message}
 finally{running=false}
 const status=new Date().toLocaleString('ja-JP')+'　'+result;
 await browser.storage.local.set({status});
 return status;
}
browser.runtime.onMessage.addListener(m=>sync(m.code));
browser.alarms.onAlarm.addListener(()=>sync());
browser.alarms.create('sync',{periodInMinutes:1});
browser.runtime.onInstalled.addListener(d=>{if(d.reason==='install')browser.runtime.openOptionsPage()});
sync();
