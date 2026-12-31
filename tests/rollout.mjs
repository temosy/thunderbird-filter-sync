// Run with Node 22+ for development only. No real profile or network access.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../addon/background.js',import.meta.url),'utf8');
let now=100000000;
const noop=()=>{};
const alerts=[];
let click,message,opened=0;
async function boot(data,version='2.6.0'){
  let report;
  const event={addListener:noop};
  const browser={
    notifications:{onClicked:{addListener:f=>click=f},create:async(id,options)=>alerts.push({id,...options})},
    storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v))}},
    publisher:{onReport:{addListener:f=>report=f},start:noop,stop:noop,previousActive:()=>false},
    runtime:{openOptionsPage:()=>opened++,getManifest:()=>({version}),onInstalled:event,getURL:path=>path,onMessage:{addListener:f=>message=f}},
    alarms:{create:noop,onAlarm:event}
  };
  await vm.runInNewContext(src,{browser,crypto,TextEncoder,Date:{now:()=>now}});
  return (id,extra={})=>report(JSON.stringify({id,name:'device '+id,account:'A',version:'2.5.0',seen:now,capable:true,ok:true,...extra}));
}
const parent=()=>({settings:{role:'parent',account:'A'}});
const data=parent();
let report=await boot(data);
now+=2*86400000;
const [a,b]=await Promise.all([report('a'),report('b')]);
assert.ok(a&&b&&a!==b);
assert.equal(await report('same',{version:'2.6.0'}),'');
assert.equal(await report('ahead',{version:'2.7.0'}),'');
assert.equal(await report('legacy',{capable:false}),'');
assert.ok(!await report('other',{account:'B'}));
assert.equal(await report('a',{version:'2.6.0'}),'');
assert.equal(data.devices[0].job.state,'updated');
assert.equal(await report('b',{update:{token:b,state:'current'}}),'');
report=await boot(data);
assert.equal(await report('b'),'');
now+=600001;
const retry=await report('b');
assert.ok(retry&&retry!==b);
now+=600001;
assert.equal(await report('b',{update:{token:retry,state:'failed'}}),'');
assert.equal(await report('b'),'');
data.settings.autoChildren=false;
assert.equal(await report('c'),'');
for(const lastVersion of ['2.6.0','2.7.0']){
  assert.equal(await (await boot({...parent(),lastVersion}))('d'),'');
}
const fresh={};
const first=await boot(fresh);
fresh.settings=parent().settings;
assert.equal(await first('e'),'');
console.log('rollout tests passed');

const profile=parent();
report=await boot(profile,'2.7.0');
alerts.length=0;
const failToken=await report('x');
const failed={update:{token:failToken,state:'failed'}};
await report('x',{update:{token:'wrong',state:'failed'}});
assert.equal(alerts.length,0);
await report('x',failed);
assert.equal(alerts.length,1);
assert.match(alerts[0].message,/device x.*失敗/);
click(alerts[0].id);
assert.equal(opened,1);
report=await boot(profile,'2.7.0');
await report('x',failed);
assert.equal(alerts.length,1);
now+=600001;
const next=await report('x',failed);
await report('x',{update:{token:next,state:'failed'}});
assert.equal(alerts.length,1);
await report('x',{version:'2.7.0'});
assert.equal(profile.devices[0].job.issue,'');
for(const state of ['pending','checking','current','disabled','denied']){
  const token=await report(state);
  await report(state,{update:{token,state}});
}
assert.equal(alerts.length,3);
now+=600001;
const token=await report('current');
await report('current',{update:{token,state:'current'}});
assert.equal(alerts.length,4);
assert.match(alerts.at(-1).message,/再確認/);
console.log('notification tests passed');

const retryData=parent();
retryData.devices=['failed','failed','failed','failed','failed','updated','disabled','denied',
  'current','pending','checking','expired','queued','sent','failed','failed'].map((state,i)=>({
  id:String(i),account:i===2?'B':'A',capable:i!==3,version:'2.7.0',ok:false,
  job:{state,token:'old'+i,created:now-(i===4?59999:60000)}
}));
await boot(retryData,'2.8.0');
const failedJobs=Object.fromEntries(retryData.devices.map(d=>[d.id,d.job.token]));
const retryMessage={requestUpdate:Object.keys(failedJobs),account:'A',failedJobs};
retryData.devices[14].job.token='replaced';
retryData.devices[15].job.state='updated';
const before=structuredClone(retryData.devices);
const options={url:'options.html'};
assert.equal(message(retryMessage,{url:'other'}),undefined);
assert.match(await message(retryMessage,options),/対象 2 台、スキップ 14 台/);
assert.deepEqual(retryData.devices.slice(2),before.slice(2));
const jobs=retryData.devices.slice(0,2).map(d=>d.job);
assert.ok(jobs.every(j=>j.state==='queued'&&j.created===now));
assert.notEqual(jobs[0].token,jobs[1].token);
assert.match(await message(retryMessage,options),/対象 0 台/);
assert.match(await message({requestUpdate:'5',account:'A'},options),/更新を予約/);
assert.match(await message({requestUpdate:['6','7'],account:'A'},options),/更新予約 2 台/);
console.log('failed-only retry tests passed');

// An approval must refer to the exact endpoint offered by this parent.
// A changed endpoint, a stale click, or a missing row must not mutate accounts.
const accountData={}, applied=[];
const accountContext=vm.createContext({crypto,TextEncoder,Date,browser:{
  storage:{local:{get:async()=>structuredClone(accountData),set:async v=>Object.assign(accountData,structuredClone(v))}},
  publisher:{applyAccount:async json=>{
    const {item,remove,verify}=JSON.parse(json);
    if(verify)return 'match';
    applied.push(remove?'remove':item.key);
    return JSON.stringify({created:true,email:item?.email});
  }}
}});
vm.runInContext(src.slice(0,src.indexOf('async function identity'))+'\n'+src.slice(src.indexOf('async function syncSettings')),accountContext);
const sync=accountContext.syncSettings;
const item={key:'server1',imap:{host:'example.invalid'},minutes:15,email:'test@example.invalid'};
const bundle={items:[item],removed:[],failed:0};
assert.equal((await sync(bundle,{})).ok,false);
const approveSettings=accountData.accountPreview.pending;
item.imap.host='changed.invalid';
assert.equal((await sync(bundle,{approveSettings})).ok,false);
assert.equal(applied.length,0);
item.imap.host='example.invalid';
assert.equal((await sync(bundle,{approveSettings})).ok,true);
await sync(bundle,{});
assert.deepEqual(applied,['server1']);
item.minutes=30;
await sync(bundle,{});
assert.deepEqual(applied,['server1','server1']);
await sync(undefined,{});
await sync({items:[],removed:[]},{});
assert.equal(applied.length,2);
const gone={items:[],removed:['server1']};
await sync(gone,{});
assert.equal(applied.length,2);
await sync(gone,{removeSettings:accountData.accountPreview.deletions[0]});
assert.equal(applied.at(-1),'remove');
assert.deepEqual(accountData.accountLinks,{});
console.log('account approval and removal tests passed');

// The report contains codes in the issued order, never the child's account data.
const publisherSource=readFileSync(new URL('../addon/publisher.js',import.meta.url),'utf8');
const decode=vm.runInNewContext('('+publisherSource.slice(publisherSource.indexOf('function readSyncReport('),
  publisherSource.indexOf('function verifyAccount('))+')');
const context={keys:['server1','server2'],blocked:['server3'],rules:true,enabled:true,removed:1};
const settingsReport={states:'SP',deletions:1,removeErrors:0};
const reportData={rules:'ok',settingsReport};
const detail=decode(context,reportData);
assert.equal(detail.accounts.map(a=>a.key+'='+a.state).join(','),'server1=S,server2=P,server3=B');
assert.equal(detail.deletions,1);
assert.equal(decode(context,{ok:true}),null);
for(const changes of [{states:'S'},{states:'SSS'},{states:'SX'},{deletions:2},{removeErrors:2}]){
  assert.ok(decode(context,{rules:'ok',settingsReport:{...settingsReport,...changes}}).invalid);
}
const perDevice=parent();
const sendReport=await boot(perDevice,'2.12.0');
await sendReport('a',{version:'2.12.0',sync:detail,ok:false});
const firstSeen=now;
now+=60000;
await sendReport('a',{version:'2.12.0',sync:decode(context,{rules:'error',settingsReport:{...settingsReport,states:'DS'}}),ok:false});
assert.equal(perDevice.devices[0].sync.accounts[0].success,firstSeen);
assert.equal(perDevice.devices[0].sync.accounts[1].success,now);
assert.equal(perDevice.devices[0].sync.accounts[2].success,null);
assert.equal(perDevice.devices[0].success,null);
assert.equal((await sync(bundle,{})).report.states,'P');
const accepted=await sync(bundle,{approveSettings});
assert.equal(accepted.report.states,'S');
assert.ok(!JSON.stringify(accepted.report).includes('example.invalid'));
console.log('per-device account report tests passed');
