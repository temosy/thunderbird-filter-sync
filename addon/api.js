'use strict';
const {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
const check=(v,msg)=>{if(!v)throw Error(msg)};
function parse(block,prefix){
 const m=/^name="([^"\r\n]+)"\nenabled="(yes|no)"\ntype="(1|16|17|32|48)"\naction="Move to folder"\nactionValue="([^"\r\n]+)"\ncondition="([^"\r\n]+)"$/.exec(block);
 check(m&&!/[\x00-\x09\x0b-\x1f\\]/.test(block)&&m[4].startsWith(prefix),'未対応の移動ルールがあります。');
 const fields=new Map([['from','Sender'],['subject','Subject'],['to','To'],['cc','CC'],['to or cc','ToOrCC']]);
 const ops=new Map([['is','Is'],["isn't",'Isnt'],['contains','Contains'],["doesn't contain",'DoesntContain'],['begins with','BeginsWith'],['ends with','EndsWith']]);
 let tail=m[5],terms=[];
 while(tail){
  const x=/^(AND|OR) \(([^,]+),([^,]+),([^(),]+)\)(?: |$)/.exec(tail);
  check(x&&fields.has(x[2])&&ops.has(x[3]),'未対応の条件があります。'+m[1]);
  const a=Ci.nsMsgSearchAttrib[fields.get(x[2])],o=Ci.nsMsgSearchOp[ops.get(x[3])];
  check(Number.isInteger(a)&&Number.isInteger(o),'条件を解釈できません。');
  terms.push([a,o,x[1]==='AND',x[4]]);
  tail=tail.slice(x[0].length);
 }
 return {name:m[1],enabled:m[2]==='yes',type:Number(m[3]),uri:m[4],terms};
}
function matches(f,r){
 if(!r||f.unparseable||f.temporary||f.enabled!==r.enabled||f.filterType!==r.type||f.actionCount!==1)return false;
 const a=f.getActionAt(0);
 if(a.type!==Ci.nsMsgFilterAction.MoveToFolder||a.targetFolderUri!==r.uri)return false;
 const ts=Array.from(f.searchTerms);
 return ts.length===r.terms.length&&ts.every((t,i)=>{
  const [attr,op,and,value]=r.terms[i];
  return !t.matchAll&&!t.beginsGrouping&&!t.endsGrouping&&t.attrib===attr&&t.op===op&&t.booleanAnd===and&&t.value.str===value;
 });
}
function make(list,r){
 const f=list.createFilter(r.name);
 f.enabled=r.enabled;f.filterType=r.type;
 for(const [attr,op,and,value] of r.terms){
  const t=f.createTerm();t.attrib=attr;t.op=op;t.booleanAnd=and;
  const v=t.value;v.attrib=attr;v.str=value;t.value=v;f.appendTerm(t);
 }
 const a=f.createAction();a.type=Ci.nsMsgFilterAction.MoveToFolder;a.targetFolderUri=r.uri;f.appendAction(a);
 check(matches(f,r),'作成した条件を確認できません。');
 return f;
}
function apply(data){
 const {old,blocks}=JSON.parse(data);
 check(Array.isArray(old)&&Array.isArray(blocks),'ルールの形式を確認してください。');
 if(!old.length&&!blocks.length)return 'OK:0 件（変更なし）';
 // Use the previous account until its last managed rule has been removed.
 const source=(old[0]??blocks[0]).match(/^actionValue="(imap:\/\/([^@/"]+)@([^/"]+)\/)/m);
 check(source,'移動先の IMAP アカウントを判別できません。');
 const [,prefix,login,host]=source,user=decodeURIComponent(login);
 const servers=Array.from(MailServices.accounts.allServers).filter(s=>s.type==='imap'&&(s.hostname??s.hostName)===host&&(s.username??s.userName)===user);
 check(servers.length===1,'対象の IMAP アカウントを確認してください。');
 const server=servers[0],list=server.getFilterList(null);
 const before=Array.from({length:list.filterCount},(_,i)=>list.getFilterAt(i));
 const byName=rows=>{
  const m=new Map();
  for(const b of rows){const r=parse(b,prefix);check(!m.has(r.name),'親機に同名ルールがあります。');m.set(r.name,r)}
  return m;
 };
 const past=byName(old),next=byName(blocks),local=[],managed=new Map();
 for(const f of before){
  const n=f.filterName;
  if(!past.has(n)&&!next.has(n)){local.push(f);continue}
  check(!managed.has(n)&&(matches(f,past.get(n))||matches(f,next.get(n))),'子機で同名ルールが変更されています。'+n);
  managed.set(n,f);
 }
 for(const n of past.keys())check(!next.has(n)||managed.has(n),'子機でルールが削除されています。'+n);
 const target=local.slice();
 for(const r of next.values()){
  const existing=managed.get(r.name);
  if(existing&&matches(existing,r)){target.push(existing);continue}
  let folder=server.rootFolder;
  let uri=prefix.slice(0,-1);
  for(const segment of r.uri.slice(prefix.length).split('/')){
   uri+='/'+segment;
   folder=Array.from(folder.subFolders).find(child=>child.URI===uri);
   if(!folder)break;
  }
  check(folder&&folder.server.key===server.key&&folder.parent&&!folder.getFlag(Ci.nsMsgFolderFlags.Queue)&&
   !folder.getFlag(Ci.nsMsgFolderFlags.ImapNoselect),'移動先を購読してください。'+r.uri.slice(prefix.length));
  target.push(make(list,r));
 }
 const unchanged=before.length===target.length&&before.every((f,i)=>f===target[i]);
 if(!unchanged){
  const file=server.localPath.clone();file.append('msgFilterRules.dat');
  if(file.exists()){
   const dir=Services.dirsvc.get('ProfD',Ci.nsIFile);dir.append('TBFilterBackups');
   if(!dir.exists())dir.create(Ci.nsIFile.DIRECTORY_TYPE,0o700);
   check(!dir.isSymlink()&&!file.isSymlink(),'バックアップ先を確認してください。');
   file.copyTo(dir,'rules-'+Date.now()+'.dat');
  }
  const replace=rows=>{
   for(let i=list.filterCount-1;i>=0;i--)list.removeFilterAt(i);
   for(const f of rows)list.insertFilterAt(list.filterCount,f);
  };
  try{replace(target);list.saveToDefaultFile()}
  catch(e){replace(before);throw e}
 }
 return 'OK:'+next.size+' 件'+(unchanged?'（変更なし）':'（更新）');
}
this.lanFilters=class extends ExtensionCommon.ExtensionAPI{
 getAPI(){return {lanFilters:{async apply(data){
  try{return apply(data)}catch(e){return '同期を保留しました。'+e.message}
 }}}}
};
