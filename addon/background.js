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
  const r=await fetch('http://'+host+':49638/v1',{headers:{'X-TB-Auth':proof,'X-TB-Challenge':nonce,...(report?{'X-TB-Report':'1','X-TB-Accounts':'1'}:{})},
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
async function acknowledge(settings,ticket,ok,rules,settingsReport){
  if(!/^[0-9a-f]{48}$/.test(ticket))throw Error('invalid ticket');
  const {id,name}=await identity();
  const version=browser.runtime.getManifest().version;
  const raw=Uint8Array.from(settings.code.match(/../g),x=>parseInt(x,16));
  const key=await crypto.subtle.importKey('raw',await sign(raw,'tb-sync-1/report'),'AES-GCM',false,['encrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const {lastUpdate}=await store.get('lastUpdate');
  const update=lastUpdate?{token:lastUpdate.token,state:lastUpdate.state}:null;
  const body=enc(JSON.stringify({id,name,version,ok,checkUpdates:true,update,rules,settingsReport}));
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc(ticket)},key,body);
  const r=await fetch('http://'+settings.host+':49638/v1/result',{
    headers:{'X-TB-Ticket':ticket,'X-TB-Result':hex(iv)+hex(cipher)},
    cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!r.ok)throw Error('report rejected');
  const packet=new Uint8Array(await r.arrayBuffer());
  if(!packet.length)return;
  if(packet.length!==60)throw Error('bad command');
  const commandKey=await crypto.subtle.importKey('raw',await sign(raw,'tb-sync-1/update-check'),'AES-GCM',false,['decrypt']);
  const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),additionalData:enc(ticket+id)},
    commandKey,packet.slice(12));
  const token=new TextDecoder().decode(decoded);
  if(!/^[0-9a-f]{32}$/.test(token)||token===lastUpdate?.token)return;
  if(lastUpdate&&Date.now()-lastUpdate.started<55000)return;
  // Persist before invoking Thunderbird because a live upgrade unloads this background page.
  const task={token,state:'checking',started:Date.now()};
  await store.set({lastUpdate:task});
  try{task.state=await pub.checkOwnUpdate()}catch{task.state='failed'}
  await store.set({lastUpdate:task});
  // Send the outcome on the next normal sync, including after a restart.
}
// Multiple clients can report simultaneously. Serialize read-modify-write operations.
let reports=Promise.resolve();
const requestTTL=24*60*60*1000;
function newer(v,base){
  const a=v.split('.').map(Number),b=base.split('.').map(Number);
  for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i];
  return false;
}
const installedVersion=browser.runtime.getManifest().version;
// Pre-2.6 profiles have no recorded version. An existing parent is an upgrade.
async function recordVersion(){
  const {lastVersion,settings}=await store.get(['lastVersion','settings']);
  if(lastVersion===installedVersion)return;
  const upgraded=!lastVersion||newer(installedVersion,lastVersion);
  const rollout=upgraded&&settings?.role==='parent'&&settings.autoChildren!==false
    ?{version:installedVersion,account:settings.account,started:Date.now()}:null;
  await store.set({lastVersion:installedVersion,rollout});
}
// Create the command on contact so an offline device cannot miss the manual 24h window.
function followParent(row,previous,rollout,settings){
  row.autoVersion=previous?.autoVersion;
  if(!row.capable||settings.autoChildren===false||rollout?.account!==row.account||
     rollout?.version!==installedVersion||!newer(installedVersion,row.version))return;
  const job=row.job;
  const age=job?Date.now()-job.created:Infinity;
  const retry=job?.auto===installedVersion&&job.attempt===1&&
    ['current','failed'].includes(job.state)&&age>=600000;
  if(row.autoVersion===installedVersion&&!retry)return;
  if(job&&age<requestTTL){
    if(['queued','sent'].includes(job.state)){
      row.autoVersion=installedVersion;
      return;
    }
    if(['pending','checking'].includes(job.state)||age<60000)return;
    if(job.created>=rollout.started&&!job.auto){
      row.autoVersion=installedVersion;
      return;
    }
  }
  row.autoVersion=installedVersion;
  row.job={token:newCode(),created:Date.now(),from:row.version,state:'queued',
    auto:installedVersion,attempt:retry?2:1,notified:retry?job.notified:null};
}
function requestUpdate(id,account,failedJobs){
  reports=reports.catch(()=>{}).then(async()=>{
    const {devices=[],settings}=await store.get(['devices','settings']);
    if(settings?.role!=='parent'||settings.account!==account)
      return '親機の設定が変わりました。一覧を確認してください。';
    // Only target the snapshot confirmed in options, rechecking live state under the report queue.
    const batch=Array.isArray(id);
    const targets=new Set(batch?id:[id]);
    const now=Date.now();
    let count=0;
    for(const row of devices){
      if(row.account!==account||!targets.has(row.id)||!row.capable)continue;
      const prev=row.job;
      // Only retry the exact failure that was visible at confirmation time.
      if(failedJobs&&(prev?.state!=='failed'||failedJobs[row.id]!==prev.token))continue;
      if(prev){
        const age=now-prev.created;
        const busy=['queued','sent','checking','pending'].includes(prev.state);
        if(age<60000||(batch&&busy&&age<requestTTL)){
          if(!batch)return '再確認は1分後に行ってください。';
          continue;
        }
      }
      row.job={token:newCode(),created:now,from:row.version,state:'queued'};
      count++;
    }
    if(count)await store.set({devices});
    if(failedJobs)return '再試行の対象 '+count+' 台、スキップ '+(targets.size-count)+' 台。'+
      (count?'次の通信時に更新を確認します。':'状態が変わったため予約しませんでした。');
    if(batch)return '更新予約 '+count+' 台、スキップ '+(targets.size-count)+' 台。非対応・指示中・直近の指示などは除外しました。';
    if(!count)return 'この子機は更新指示に対応していません。';
    return '更新を予約しました。次の通信時に子機が確認します。';
  });
  return reports;
}
const alertPrefix='filter-update-';
browser.notifications.onClicked.addListener(id=>{
  if(id.startsWith(alertPrefix))browser.runtime.openOptionsPage();
});
function updateIssue(row){
  const job=row.job;
  if(!job)return '';
  switch(job.state){
    case 'failed':return '更新の確認またはインストールに失敗しました。子機の通信状況を確認してください。';
    case 'denied':return '更新がキャンセルされました。子機で権限と更新画面を確認してください。';
    case 'disabled':return '子機の自動更新が無効です。アドオンの自動更新設定を確認してください。';
    case 'current':
      if(job.attempt===2&&job.auto&&newer(job.auto,row.version))
        return '再確認しても新版が見つかりません。子機の対応バージョンと配布状況を確認してください。';
  }
  return '';
}
async function notifyIssue(row){
  try{
    await browser.notifications.create(alertPrefix+row.id,{
      type:'basic',title:'振り分け同期 ・ 子機の更新要確認',
      message:row.name+'（v'+row.version+'） '+row.job.issue
    });
  }catch(e){console.warn('通知を表示できませんでした',e)}
}
pub.onReport.addListener(json=>{
  const row=JSON.parse(json);
  reports=reports.catch(()=>{}).then(async()=>{
    const {settings,devices=[],rollout}=await store.get(['settings','devices','rollout']);
    if(settings?.role!=='parent'||settings.account!==row.account)return;
    const previous=devices.find(d=>d.id===row.id&&d.account===row.account);
    if(previous&&previous.seen>row.seen)return;
    row.success=row.ok?row.seen:previous?.success||null;
    if(row.sync){
      for(const a of row.sync.accounts){
        const last=previous?.sync?.accounts.find(old=>old.key===a.key);
        a.success=a.state==='S'?row.seen:last?.success||null;
      }
    }
    let job=previous?.job;
    if(job){
      row.job=job;
      if(newer(row.version,job.from))job.state='updated';
      else if(job.state!=='updated'&&row.update?.token===job.token)job.state=row.update.state;
      else if(['queued','sent'].includes(job.state)&&row.seen-job.created>=requestTTL)job.state='expired';
    }
    // A late first failure report can arrive after the retry deadline.
    // Show it before replacing the job on a subsequent poll.
    const incoming=updateIssue(row);
    if(incoming&&incoming!==job.issue&&row.update?.token===job.token)
      row.autoVersion=previous.autoVersion;
    else followParent(row,previous,rollout,settings);
    job=row.job;
    const deliver=(!job?.auto||settings.autoChildren!==false)&&row.capable&&job&&['queued','sent'].includes(job.state)&&Date.now()-job.created<requestTTL;
    if(deliver)job.state='sent';
    // Persist the warning with the job before notifying. Repeated reports and restarts
    // must not repeat it, even if the OS suppresses the desktop notification.
    const issue=updateIssue(row);
    const notify=issue&&row.update?.token===job.token&&job.notified!==issue;
    if(job){
      job.issue=issue;
      if(notify)job.notified=issue;
    }
    delete row.update;
    const rest=devices.filter(d=>d.id!==row.id||d.account!==row.account);
    await store.set({devices:[row,...rest].slice(0,256)});
    if(notify)void notifyIssue(row);
    if(deliver)return job.token;
    return '';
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
      const choices=await pub.accounts();
      const server=choices.find(s=>s.key===account);
      const share=message.share||{};
      const selected=choices.filter(s=>share.keys?.includes(s.key)).map(({key,uri})=>({key,uri}));
      if(share.rules===false&&!selected.length)throw Error('同期項目を選んでください。');
      next.share={selected,rules:share.rules!==false,smtp:!!share.smtp,sender:!!share.sender,
        folders:!!share.folders,deletion:!!share.deletion};
      if(!server)throw Error('配信元を選んでください。');
      Object.assign(next,{account,uri:server.uri,autoChildren:message.autoChildren!==false});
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
    if(current.host!==next.host||current.code!==next.code||current.role!==next.role){
      change.accountLinks={};change.accountPreview=null;
    }
    if(next.role==='child'&&typeof message.deviceName==='string')change.deviceName=message.deviceName.trim();
    await store.set(change);
  }
  if(next.role==='parent')return pub.start(JSON.stringify(next));
  await pub.stop();
  if(next.role!=='child'||!validHost(next.host))throw Error('役割と接続先を確認してください。');
  if(!await browser.permissions.contains({origins:['http://'+next.host+'/*']}))
    throw Error('設定画面で子機の接続先を許可してください。');
  const reply=await receive(next.code,next.host,true);
  const {blocks,ticket,accounts}=Array.isArray(reply)?{blocks:reply}:reply;
  let settingResult;
  try{settingResult=await syncSettings(accounts,message)}
  catch(e){settingResult={ok:false,text:'設定保留 '+e.message}}
  const {old=[]}=await store.get('old');
  let ok=false, msg;
  try{
    msg=blocks===null?'OK:移動ルール停止中':await browser.lanFilters.apply(JSON.stringify({old,blocks}));
    if(msg.startsWith('OK:')){
      if(blocks!==null&&JSON.stringify(old)!==JSON.stringify(blocks))await store.set({old:blocks});
      ok=true;
      msg='同期済み　'+msg.slice(3);
    }
  }catch(e){msg='同期を保留しました。'+e.message}
  if(settingResult.text)msg+='　'+settingResult.text;
  const rules=blocks===null?'off':ok?'ok':'error';
  ok=ok&&settingResult.ok;
  if(ticket){
    try{await acknowledge(next,ticket,ok,rules,settingResult.report||null)}
    catch{msg+='（親機への結果報告に失敗）'}
  }
  return msg;
}
// Serialize role changes with automatic ticks, including any in-flight fetch.
let queue=recordVersion().catch(e=>console.error('版の記録に失敗しました',e));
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
browser.runtime.onMessage.addListener((m,sender)=>{
  if((m.approveSettings||m.removeSettings)&&sender.url!==browser.runtime.getURL('options.html'))return;
  if(m.requestUpdate){
    if(sender.url!==browser.runtime.getURL('options.html'))return;
    return requestUpdate(m.requestUpdate,m.account,m.failedJobs);
  }
  return m.identity?identity():schedule(m);
});
browser.alarms.onAlarm.addListener(a=>{if(a.name==='sync')schedule()});
browser.alarms.create('sync',{periodInMinutes:1});
browser.runtime.onInstalled.addListener(d=>{if(d.reason==='install')browser.runtime.openOptionsPage()});
schedule();

// Approval is local to this pairing and binds the exact server, sender, destination
// and signature settings. No parent message can grant approval on the child.
async function syncSettings(bundle,message){
  const {accountLinks={},accountPreview}=await store.get(['accountLinks','accountPreview']);
  if(!bundle){
    if(accountPreview)await store.set({accountPreview:null});
    return {ok:true,text:'',report:{states:'',deletions:0,removeErrors:0}};
  }
  const {items,removed,failed}=bundle;
  if(!Array.isArray(items)||!Array.isArray(removed)||items.length>128)throw Error('配信内容を確認してください。');
  const previousLinks=JSON.stringify(accountLinks);
  const pending=[],deletions=[],errors=[];
  // One code per delivered account in order. Never return addresses, settings or exception text.
  const report={states:'',deletions:0,removeErrors:0};
  let synced=0;
  for(const item of items){
    if(!/^server\d+$/.test(item.key))throw Error('アカウント識別子が不正です。');
    const link=accountLinks[item.key];
    const {minutes,check,startup,label,...sensitive}=item;
    const hash=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',enc(JSON.stringify(sensitive)))));
    const summary={key:item.key,hash,email:item.email,imap:item.imap,smtp:item.smtp,
      reply:item.sender?.reply,signature:item.sender?.signature?.text,folders:item.folders,name:item.sender?.name};
    if(link?.hash!==hash&&!message.approveSettings?.some(p=>p.key===item.key&&p.hash===hash)){
      pending.push(summary);report.states+='P';continue;
    }
    try{
      const digest=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',enc(JSON.stringify(item)))));
      let current=link;
      if(link?.digest!==digest){
        const info=JSON.parse(await pub.applyAccount(JSON.stringify({item,known:link})));
        current=accountLinks[item.key]={...info,hash,digest};
      }
      const match=await pub.applyAccount(JSON.stringify({item,known:current,verify:true}));
      if(match!=='match'){
        report.states+='D';
        errors.push(item.email+' 子機の設定が異なります。');
        continue;
      }
      synced++;report.states+='S';
    }catch(e){report.states+='E';errors.push(item.email+' '+e.message)}
  }
  for(const key of removed){
    const link=accountLinks[key];
    if(!link?.created||items.some(d=>d.key===key))continue;
    if(message.removeSettings?.key===key&&message.removeSettings?.hash===link.hash){
      try{
        await pub.applyAccount(JSON.stringify({remove:true,known:link}));
        delete accountLinks[key];
      }catch(e){report.removeErrors++;errors.push(e.message);deletions.push({key,email:link.email,hash:link.hash})}
    }else deletions.push({key,email:link.email,hash:link.hash});
  }
  report.deletions=deletions.length;
  const preview=pending.length||deletions.length?{pending,deletions}:null;
  if(JSON.stringify(accountPreview)!==JSON.stringify(preview)||previousLinks!==JSON.stringify(accountLinks))
    await store.set({accountLinks,accountPreview:preview});
  return {report,ok:!pending.length&&!errors.length&&!failed,text:'設定同期 '+synced+' 件'+
    (pending.length?'　承認待ち '+pending.length+' 件':'')+(failed?'　親機側で保留 '+failed+' 件':'')+
    (errors.length?'　設定保留 '+errors.join(' / '):'')};
}
