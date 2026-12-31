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
