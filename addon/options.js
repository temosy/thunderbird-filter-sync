const el=id=>document.getElementById(id), form=document.querySelector('form');
const role=()=>form.elements.role.value;
const roles={parent:'親機',child:'子機',off:'停止'};
let active='off', savedCode='', hideTimer;
function conceal(){
  clearTimeout(hideTimer);
  el('code').type='password';
  el('show').textContent='表示';
}
function codeState(){
  const parent=role()==='parent';
  const changed=el('code').value.trim()!==savedCode;
  el('renew').hidden=!parent;
  el('undo').hidden=!changed;
  el('warning').hidden=!(parent&&savedCode&&changed&&el('code').value.trim());
}
el('renew').onclick=()=>{
  conceal();
  el('code').value=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
  codeState();
  el('note').textContent='新しいコードは未保存です。「親機として配信」で確定します。';
};
el('undo').onclick=()=>{el('code').value=savedCode;render()};
el('code').oninput=codeState;
document.addEventListener('visibilitychange',()=>{if(document.hidden)conceal()});
const version=browser.runtime.getManifest().version;
el('version').textContent='v'+version;
const accountNames=new Map();
function displayDevices(devices,account){
  const rows=devices.filter(d=>d.account===account).sort((a,b)=>a.name.localeCompare(b.name,'ja')||a.id.localeCompare(b.id));
  const issues=rows.filter(d=>d.job?.issue);
  el('updateIssues').hidden=!issues.length;
  el('issueCount').textContent='アドオン更新の確認が必要な子機　'+issues.length+' 台';
  el('issueList').replaceChildren(...issues.map(d=>{
    const item=document.createElement('li');
    item.textContent=d.name+'（ID '+d.id.slice(0,6)+'、v'+d.version+'） '+d.job.issue;
    return item;
  }));
  el('count').textContent=rows.length+' 台';
  el('empty').hidden=rows.length>0;
  el('grid').hidden=el('legend').hidden=!rows.length;
  const retry=el('retryFailed');
  const failures=rows.filter(d=>d.capable&&d.job?.state==='failed');
  const now=Date.now();
  const ready=failures.filter(d=>now-d.job.created>=60000);
  el('retryWait').hidden=ready.length===failures.length;
  retry.disabled=!ready.length;
  retry.textContent='失敗した子機だけ再試行（'+ready.length+' 台）';
  retry.onclick=async()=>{
    if(!ready.length||!confirm('アドオンの更新に失敗した '+ready.length+' 台だけに再試行を指示しますか？ 次の通信時に正式版を確認し、新版があればインストールします。'))return;
    const snapshot=Object.fromEntries(ready.map(d=>[d.id,d.job.token]));
    await sendUpdate(retry,Object.keys(snapshot),'',snapshot);
  };
  const all=el('updateAll');
  const capable=rows.filter(d=>d.capable).length;
  all.disabled=!capable;
  all.onclick=async()=>{
    if(!capable||!confirm('一覧の '+rows.length+' 台のうち、対応する '+capable+' 台に「振り分け同期」の更新を指示しますか？ 次の通信時に正式版を確認し、新版があればインストールします。指示中・直近の予約は除外します。オフラインの子機も24時間以内に通信すれば対象になります。'))return;
    await sendUpdate(all,rows.map(d=>d.id));
  };
  async function sendUpdate(button,requestUpdate,prefix='',failedJobs=null){
    button.disabled=true;
    try{
      const result=await browser.runtime.sendMessage({requestUpdate,account,failedJobs});
      el('requestStatus').textContent=prefix+(result||'指示を保存できませんでした。');
    }catch{el('requestStatus').textContent='指示に失敗しました。設定を開き直してください。'}
    finally{await refresh()}
  }
  const body=el('rows');
  body.replaceChildren();
  function cell(tr,text){
    const td=tr.insertCell();
    td.textContent=text;
    return td;
  }
  function detail(td,text){
    const span=document.createElement('span');
    span.textContent=text;
    td.append(span);
  }
  function date(tr,stamp){
    const td=cell(tr,stamp?'':'未成功');
    if(!stamp)return;
    const time=document.createElement('time'),d=new Date(stamp);
    time.dateTime=d.toISOString();
    time.textContent=d.toLocaleDateString('ja-JP',{year:'numeric',month:'2-digit',day:'2-digit'});
    detail(time,d.toLocaleTimeString('ja-JP',{hour12:false}));
    td.append(time);
  }
  for(const d of rows){
    const tr=body.insertRow();
    const name=cell(tr,d.name);
    if(!d.name.endsWith(d.id.slice(0,6)))detail(name,'ID '+d.id.slice(0,6));
    const v=cell(tr,'v'+d.version);
    if(d.version!==version)detail(v,'親機と異なる');
    date(tr,d.success);
    const stale=Date.now()-d.seen>=180000;
    const sync=d.sync;
    const state=cell(tr,sync?{ok:'成功',error:'失敗',off:'停止中'}[sync.rules]:'個別報告なし');
    if(!sync)detail(state,d.ok?'全体：成功':'全体：失敗');
    state.className=stale||(sync?sync.rules==='error':!d.ok)?'issue':'good';
    if(stale)detail(state,'報告なし');
    const settings=cell(tr,'');
    settings.className='accountState';
    if(!sync)settings.textContent='未報告（子機 v2.12.0 以上が必要）';
    else if(sync.invalid)settings.textContent='設定結果を取得できません';
    else if(!sync.enabled)settings.textContent='配信オフ';
    else{
      const labels={S:'同期済み',P:'承認待ち',E:'反映エラー',D:'子機と不一致',B:'親機で保留'};
      const n=sync.accounts.filter(a=>a.state==='S').length;
      settings.textContent=sync.accounts.length?n+' / '+sync.accounts.length+' 件 同期済み':'対象なし';
      for(const a of sync.accounts){
        const time=a.success?'　最終一致 '+new Date(a.success).toLocaleString('ja-JP'):'';
        detail(settings,(accountNames.get(a.key)||a.key)+'　'+labels[a.state]+time);
        settings.lastChild.className=a.state==='S'?'good':'issue';
      }
      if(sync.deletions)detail(settings,'削除確認待ち '+sync.deletions+' 件'+
        (sync.removeErrors?'（うちエラー '+sync.removeErrors+' 件）':''));
    }
    if(stale)detail(settings,'前回の報告内容');
    date(tr,d.seen);
    const action=cell(tr,'');
    if(!d.capable){
      detail(action,'子機を v2.4.0 以上に更新してください');
      continue;
    }
    const button=document.createElement('button');
    button.type='button';
    button.textContent='更新を指示';
    button.setAttribute('aria-label',d.name+' に更新を指示');
    button.onclick=async()=>{
      if(!confirm(d.name+'（ID '+d.id.slice(0,6)+'）で「振り分け同期」を更新しますか？ 次の通信時に正式版を確認し、新版があればインストールします。'))return;
      await sendUpdate(button,d.id,d.name+'　');
    };
    action.append(button);
    if(!d.job)continue;
    const age=Date.now()-d.job.created;
    const waiting=['queued','sent','checking'].includes(d.job.state);
    const expired=waiting&&age>=86400000;
    button.disabled=age<60000||(waiting&&!expired&&age<300000);
    const labels={queued:'次回通信待ち',sent:'送信済み・結果待ち',checking:'確認中',current:'更新なし',
      updated:'更新完了 v'+d.version,expired:'期限切れ',pending:'反映待ち・子機を確認',
      disabled:'子機の自動更新が無効',failed:'確認または更新に失敗',denied:'子機でキャンセル'};
    detail(action,labels[expired?'expired':d.job.state]);
    detail(action,(d.job.auto?'自動指示 ':'指示 ')+new Date(d.job.created).toLocaleString('ja-JP'));
  }
}
function showReview(preview){
  const root=el('review');
  root.hidden=!preview||active!=='child'||role()!=='child';
  root.replaceChildren();
  if(!preview)return;
  function add(tag,text){
    const n=document.createElement(tag);n.textContent=text;root.append(n);return n;
  }
  function action(label,msg,question){
    const b=add('button',label);b.type='button';
    b.onclick=async()=>{
      if(!confirm(question))return;
      b.disabled=true;
      try{await browser.runtime.sendMessage(msg);await refresh()}
      finally{b.disabled=false}
    };
  }
  const methods={1:'認証なし',3:'通常のパスワード',4:'暗号化パスワード',5:'GSSAPI',6:'NTLM',10:'OAuth2'};
  const endpoint=e=>e.host+':'+e.port+' '+(e.security===3?'SSL/TLS':'STARTTLS')+' '+e.user+' '+(methods[e.auth]||'未対応');
  for(const p of preview.pending){
    add('h2','アカウント設定の確認　'+p.email);
    add('pre',['IMAP '+endpoint(p.imap),p.smtp?'SMTP '+endpoint(p.smtp):'SMTP は対象外',
      p.name!==undefined?'差出人 '+p.name+'　返信先 '+(p.reply||'なし'):'',
      p.signature!==undefined?'署名 '+p.signature:'',
      p.folders?.fccFolderURI?'送信済み '+p.folders.fccFolderURI:'',
      p.folders?.draftsFolderURI?'下書き '+p.folders.draftsFolderURI:'',
      p.folders?.templatesFolderURI?'テンプレート '+p.folders.templatesFolderURI:''].filter(Boolean).join('\n'));
  }
  if(preview.pending.length)action('確認した設定を同期（'+preview.pending.length+' 件）',
    {approveSettings:preview.pending.map(({key,hash})=>({key,hash}))},
    '表示された接続先を信頼し、該当するアカウントを追加または上書きしますか？ 以後、表示名や受信間隔は自動同期されます。');
  for(const p of preview.deletions){
    add('h2','親機で削除されたアカウント');
    action(p.email+' をこの子機から外す',{removeSettings:p},
      p.email+' の設定をこの子機から削除しますか？ サーバーのメールは削除しません。ローカルのメールデータは保持します。');
  }
}
el('enableAccounts').onchange=()=>{el('shareDetails').hidden=!el('enableAccounts').checked};
function render(){
  conceal();codeState();
  const parent=role()==='parent';
  el('fields').hidden=role()==='off';
  el('source').hidden=!parent;
  el('device').hidden=role()!=='child';
  el('review').hidden=active!=='child'||role()!=='child'||!el('review').childElementCount;
  el('devices').hidden=active!=='parent'||!parent;
  if(role()==='child'&&!el('deviceName').value)
    browser.runtime.sendMessage({identity:true}).then(d=>{el('deviceName').placeholder=d.name});
  el('now').hidden=active!=='child'||role()!=='child';
  el('code').placeholder=parent?'初回は空欄で自動生成':'親機の32文字のコード';
  el('hint').textContent=parent?'親機は LAN 内に1台だけ設定してください。保存後に「表示」でコードを確認できます。':'親機と同じコードを入力してください。受信済みのルールは停止中も動作します。';
  el('save').textContent={parent:'親機として配信',child:'子機として同期',off:'同期を停止'}[role()];
  el('note').textContent=role()===active?'':'保存すると現在の役割を停止して切り替えます。';
}
async function refresh(fill=false){
  const {settings,status,checked,devices=[],deviceName='',accountPreview}=await browser.storage.local.get(['accountPreview','settings','status','checked','devices','deviceName']);
  active=settings?.role||'off';
  el('active').textContent='現在の設定　'+roles[active]+(checked?'　'+new Date(checked).toLocaleString('ja-JP'):'');
  el('status').textContent=status||'役割を選んでください。';
  if(active==='parent')displayDevices(devices,settings.account);
  el('devices').hidden=active!=='parent'||role()!=='parent';
  if(!fill){showReview(accountPreview);return}
  el('deviceName').value=deviceName;
  const cfg=settings;
  const share=cfg?.share;
  el('rules').checked=share?.rules!==false;
  el('enableAccounts').checked=!!share?.selected?.length;
  el('shareDetails').hidden=!el('enableAccounts').checked;
  for(const key of ['smtp','sender','folders','deletion'])el(key).checked=share?.[key]??(key!=='deletion');
  for(const box of el('shareList').querySelectorAll('input'))box.checked=!!share?.selected?.some(s=>s.key===box.value&&s.uri===box.dataset.uri);
  el('autoChildren').checked=cfg?.autoChildren!==false;
  savedCode=cfg?.code||'';
  el('code').value=savedCode;
  form.elements.role.value=active;
  if(cfg?.host){
    el('host').value=cfg.host;
    if(cfg.account)el('account').value=cfg.account;
  }
  render();showReview(accountPreview);
}
async function send(save){
  if(save&&role()==='parent'&&savedCode&&el('code').value.trim()&&el('code').value.trim()!==savedCode){
    if(!confirm('ペアリングコードを変更しますか？ すべての子機で新しいコードの入力が必要になります。'))return;
  }
  conceal();
  el('save').disabled=el('now').disabled=true;
  try{
    const host=el('host').value.trim();
    if(save&&role()==='child'&&host!=='192.168.1.10'){
      if(!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)||host.split('.').length!==4||
        !host.split('.').every(n=>/^(0|[1-9]\d{0,2})$/.test(n)&&+n<256))throw Error('親機の LAN アドレスを確認してください。');
      if(!await browser.permissions.request({origins:['http://'+host+'/*']}))throw Error('接続先が許可されませんでした。');
    }
    const share={keys:[]};
    for(const key of ['smtp','sender','folders','deletion','rules'])share[key]=el(key).checked;
    if(save&&role()==='parent'&&el('enableAccounts').checked){
      share.keys=Array.from(el('shareList').querySelectorAll('input:checked'),n=>n.value);
      if(!share.keys.length)throw Error('配信する IMAP アカウントを選んでください。');
      if(!confirm('選択した '+share.keys.length+' 件のアカウント設定を、ペアリングコードを持つ子機に配信しますか？'))return;
    }
    const msg=await browser.runtime.sendMessage(save?{save,share,role:role(),host,autoChildren:el('autoChildren').checked,account:el('account').value,deviceName:el('deviceName').value.trim(),code:el('code').value.trim()}:{});
    if(save&&!msg.startsWith('要確認'))await refresh(true);
    else await refresh();
    el('status').textContent=msg;
  }catch(e){el('note').textContent=e.message}
  finally{el('save').disabled=el('now').disabled=false}
}
form.onchange=e=>{if(e.target.name==='role')render()};
form.onsubmit=e=>{e.preventDefault();send(true)};
el('now').onclick=()=>send(false);
el('show').onclick=()=>{
  const show=el('code').type==='password';
  conceal();
  if(show){
    el('code').type='text';
    el('show').textContent='隠す';
    hideTimer=setTimeout(conceal,30000);
  }
};
browser.storage.onChanged.addListener(changes=>{
  if(changes.devices||changes.status||changes.checked||changes.settings)refresh();
});
setInterval(()=>{if(!document.hidden&&active==='parent')refresh()},15000);
(async()=>{
  for(const s of await browser.publisher.accounts()){
    accountNames.set(s.key,s.name);
    el('account').add(new Option(s.name,s.key));
    const label=document.createElement('label'),box=document.createElement('input');
    box.type='checkbox';box.value=s.key;box.dataset.uri=s.uri;
    label.append(box,' '+s.name);el('shareList').append(label);
  }
  await refresh(true);
})();
