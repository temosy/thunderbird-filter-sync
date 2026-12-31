const el=id=>document.getElementById(id);
async function load(){
  const {config,status}=await browser.storage.local.get(['config','status']);
  el('status').textContent=status||'アカウントを選び、配信を開始してください。';
  if(config){
    el('account').value=config.account;
    el('host').value=config.host;
    el('code').value=config.code;
  }
}
async function init(){
  for(const s of await browser.publisher.accounts())el('account').add(new Option(s.name,s.key));
  await load();
}
el('show').onclick=()=>{
  const show=el('code').type==='password';
  el('code').type=show?'text':'password';
  el('show').textContent=show?'コードを隠す':'コードを表示';
};
el('stop').onclick=async()=>{el('status').textContent=await browser.runtime.sendMessage({stop:true})};
document.querySelector('form').onsubmit=async e=>{
  e.preventDefault();
  const msg=await browser.runtime.sendMessage({start:true,account:el('account').value,
    host:el('host').value.trim(),code:el('code').value.trim()});
  await load();el('status').textContent=msg;
};
browser.storage.onChanged.addListener(changes=>{
  if(changes.status)el('status').textContent=changes.status.newValue;
  if(changes.config)load();
});
init();
