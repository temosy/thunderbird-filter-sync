const store=browser.storage.local;
const api=browser.publisher;
const generate=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
async function update(message={}){
  let {config,disabled}=await store.get(['config','disabled']);
  if(message.stop){
    await store.set({disabled:true,status:'停止中'});
    await api.stop();
    return '停止中';
  }
  if(message.start){
    const server=(await api.accounts()).find(s=>s.key===message.account);
    if(!server)return 'アカウントを選択してください。';
    config={account:server.key,uri:server.uri,host:message.host,code:message.code||config?.code||generate()};
    if(!/^[0-9a-f]{32}$/.test(config.code))return 'コードは半角の英数字 32 文字（0〜9、a〜f）で入力してください。';
    disabled=false;
    await api.stop();
    await store.set({config,disabled});
  }
  if(disabled)return '停止中';
  if(!config){
    const previous=await api.legacy();
    if(!previous)return '配信するアカウントを選んでください。';
    config=previous;
    await store.set({config});
  }
  const status=await api.start(JSON.stringify(config));
  await store.set({status});
  return status;
}
let queue=Promise.resolve();
function schedule(message){
  queue=queue.then(()=>update(message)).catch(async e=>{
    const status='配信保留　'+e.message;
    await store.set({status});return status;
  });
  return queue;
}
browser.runtime.onMessage.addListener(m=>schedule(m));
browser.alarms.onAlarm.addListener(()=>schedule());
browser.alarms.create('refresh',{periodInMinutes:1});
browser.runtime.onInstalled.addListener(d=>{if(d.reason==='install')browser.runtime.openOptionsPage()});
schedule();
