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
function render(){
  conceal();codeState();
  const parent=role()==='parent';
  el('fields').hidden=role()==='off';
  el('source').hidden=!parent;
  el('now').hidden=active!=='child'||role()!=='child';
  el('code').placeholder=parent?'初回は空欄で自動生成':'親機の32文字のコード';
  el('hint').textContent=parent?'親機は LAN 内に1台だけ設定してください。保存後に「表示」でコードを確認できます。':'親機と同じコードを入力してください。受信済みのルールは停止中も動作します。';
  el('save').textContent={parent:'親機として配信',child:'子機として同期',off:'同期を停止'}[role()];
  el('note').textContent=role()===active?'':'保存すると現在の役割を停止して切り替えます。';
}
async function refresh(fill=false){
  const {settings,status,checked}=await browser.storage.local.get(['settings','status','checked']);
  active=settings?.role||'off';
  el('active').textContent='現在の設定　'+roles[active]+(checked?'　'+new Date(checked).toLocaleString('ja-JP'):'');
  el('status').textContent=status||'役割を選んでください。';
  if(!fill)return;
  const cfg=settings;
  savedCode=cfg?.code||'';
  el('code').value=savedCode;
  form.elements.role.value=active;
  if(cfg?.host){
    el('host').value=cfg.host;
    if(cfg.account)el('account').value=cfg.account;
  }
  render();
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
    const msg=await browser.runtime.sendMessage(save?{save,role:role(),host,account:el('account').value,code:el('code').value.trim()}:{});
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
browser.storage.onChanged.addListener(()=>refresh());
(async()=>{
  for(const s of await browser.publisher.accounts())el('account').add(new Option(s.name,s.key));
  await refresh(true);
})();
