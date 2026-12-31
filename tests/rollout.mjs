// Run with Node 22+ for development only. No real profile or network access.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../addon/background.js',import.meta.url),'utf8');
let now=100000000;
const noop=()=>{};
async function boot(data,version='2.6.0'){
  let report;
  const event={addListener:noop};
  const browser={
    storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v))}},
    publisher:{onReport:{addListener:f=>report=f},start:noop,stop:noop,previousActive:()=>false},
    runtime:{getManifest:()=>({version}),onInstalled:event,onMessage:event},
    alarms:{create:noop,onAlarm:event}
  };
  await vm.runInNewContext(src,{browser,crypto,TextEncoder,Date:{now:()=>now}});
  return (id,extra={})=>report(JSON.stringify({id,account:'A',version:'2.5.0',seen:now,capable:true,ok:true,...extra}));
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
