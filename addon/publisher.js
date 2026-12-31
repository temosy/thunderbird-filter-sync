'use strict';
const {MailServices:PublisherMail}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
const {NetUtil}=ChromeUtils.importESModule('resource://gre/modules/NetUtil.sys.mjs');
const port=49638;
const servers=()=>Array.from(PublisherMail.accounts.allServers).filter(s=>s.type==='imap');
function rulesFile(server){
  const file=server.localPath.clone();
  file.append('msgFilterRules.dat');
  return file.path;
}
async function rules(server){
  const file=rulesFile(server);
  if(!await IOUtils.exists(file))throw Error('移動ルールがありません。設定だけ配信する場合はルールのチェックを外してください。');
  const raw=(await IOUtils.readUTF8(file)).replaceAll('\r\n','\n');
  const [head,...blocks]=raw.split(/(?=^name=")/m);
  if(!/^version="9"\nlogging="(yes|no)"\n+$/.test(head)) throw Error('ルールファイルの形式を確認してください。');
  const prefix=server.rootFolder.URI.replace(/\/$/,'')+'/';
  const out=[];
  for(const block of blocks){
    if(!/\ncondition="[^\n]+"\n+$/.test(block)) throw Error('ルールが保存中です。');
    const actions=block.match(/^action=.*$/gm)||[];
    if(actions.length===1 && actions[0]==='action="Move to folder"' &&
       block.includes('\nactionValue="'+prefix)) out.push(block.trimEnd());
  }
  return out;
}
function validIP(ip){
  return /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip) &&
    ip.split('.').length===4 && ip.split('.').every(x=>/^(0|[1-9]\d{0,2})$/.test(x)&&Number(x)<256);
}
function binary(bytes){
  let result='';
  for(let i=0;i<bytes.length;i+=8192)result+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return result;
}
async function responder(code,server,host,share,record){
  const win=Services.appShell.hiddenDOMWindow;
  const crypto=win.crypto,subtle=crypto.subtle,enc=s=>new win.TextEncoder().encode(s);
  const bytes=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
  const hmac={name:'HMAC',hash:'SHA-256'};
  const root=await subtle.importKey('raw',bytes(code),hmac,false,['sign']);
  const derive=label=>subtle.sign('HMAC',root,enc('tb-sync-1/'+label));
  const auth=await subtle.importKey('raw',await derive('request'),hmac,false,['verify']);
  const key=await subtle.importKey('raw',await derive('response'),'AES-GCM',false,['encrypt']);
  const reportKey=await subtle.importKey('raw',await derive('report'),'AES-GCM',false,['decrypt']);
  const commandKey=await subtle.importKey('raw',await derive('update-check'),'AES-GCM',false,['encrypt']);
  const pending=new Map();
  async function report(headers){
    const ticket=headers.get('x-tb-ticket')||'',sealed=headers.get('x-tb-result')||'';
    const context=pending.get(ticket),expires=context?.expires;
    if(!expires||expires<Date.now()||!/^[0-9a-f]{58,2048}$/.test(sealed)||sealed.length%2)return null;
    const packet=bytes(sealed);
    let data;
    try{
      const decoded=await subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),additionalData:enc(ticket)},
        reportKey,packet.slice(12));
      data=JSON.parse(new win.TextDecoder().decode(decoded));
    }catch{return null}
    if(!data||typeof data.id!=='string'||!/^[a-f0-9]{32}$/.test(data.id)||
       typeof data.version!=='string'||!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(data.version)||
       typeof data.name!=='string'||!data.name.trim()||data.name.length>40||
       /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(data.name)||
       typeof data.ok!=='boolean'||!pending.delete(ticket))return null;
    const result=data.update;
    const update=result&&typeof result.token==='string'&&/^[0-9a-f]{32}$/.test(result.token)&&
      ['checking','current','disabled','failed','pending','denied'].includes(result.state)
      ?{token:result.token,state:result.state}:null;
    const token=await record({sync:readSyncReport(context,data),id:data.id,name:data.name.trim(),version:data.version,ok:data.ok,
      seen:Date.now(),account:server.key,capable:data.checkUpdates===true,update});
    if(!token||data.checkUpdates!==true)return '';
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const sealedCommand=await subtle.encrypt({name:'AES-GCM',iv,additionalData:enc(ticket+data.id)},
      commandKey,enc(token));
    return binary(iv)+binary(new Uint8Array(sealedCommand));
  }
  return async function respond(header){
    const [request,...lines]=header.split('\r\n');
    const headers=new Map();
    for(const line of lines){
      const index=line.indexOf(':'),name=line.slice(0,index).toLowerCase();
      if(index<1||headers.has(name))return null;
      headers.set(name,line.slice(index+1).trim());
    }
    if(headers.get('host')!==host+':'+port)return null;
    if(request==='GET /v1/result HTTP/1.1')return report(headers);
    const nonce=headers.get('x-tb-challenge')||'',proof=headers.get('x-tb-auth')||'';
    if(request!=='GET /v1 HTTP/1.1'||
       !/^[a-f0-9]{48}$/.test(nonce)||!/^[a-f0-9]{64}$/.test(proof)||
       !(await subtle.verify('HMAC',auth,bytes(proof),enc(nonce))))return null;
    const blocks=share?.rules===false?null:await rules(server);
    if(blocks===null&&headers.get('x-tb-accounts')!=='1')return null;
    let payload=blocks;
    // Only new clients opt in. Bind every acknowledgement to one server-issued ticket.
    if(headers.get('x-tb-report')==='1'){
      const now=Date.now();
      for(const [id,{expires}] of pending)if(expires<now)pending.delete(id);
      if(pending.size>=512)pending.delete(pending.keys().next().value);
      const ticket=Array.from(crypto.getRandomValues(new Uint8Array(24)),v=>v.toString(16).padStart(2,'0')).join('');
      const context={expires:now+60000,keys:[],blocked:[],removed:0,rules:blocks!==null,enabled:false};
      pending.set(ticket,context);
      payload={blocks,ticket};
      if(headers.get('x-tb-accounts')==='1'&&share?.selected?.length){
        const data=exportSelected(share);
        context.enabled=true;
        context.keys=data.items.map(item=>item.key);
        context.blocked=data.blocked;
        context.removed=data.removed.length;
        payload.accounts={items:data.items,removed:data.removed,failed:data.errors.length};
      }
    }
    const data=enc(JSON.stringify(payload));
    if(data.length>4194304-28)throw Error('size');
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ciphertext=await subtle.encrypt({name:'AES-GCM',iv,additionalData:enc(nonce)},key,data);
    return binary(iv)+binary(new Uint8Array(ciphertext));
  };
}
class Listener {
  constructor(host,respond){
    this.connections=new Set();
    this.host=host;
    this.respond=respond;
    const socket=Cc['@mozilla.org/network/server-socket;1'].createInstance(Ci.nsIServerSocket);
    socket.init(port,false,16);
    try{socket.asyncListen(this);this.socket=socket}
    catch(e){socket.close();throw e}
  }
  onStopListening(){this.socket=null}
  close(){
    this.socket?.close();
    this.socket=null;
    for(const done of this.connections)done();
  }
  onSocketAccepted(socket,transport){
    const active=this.connections;
    const timer=Cc['@mozilla.org/timer;1'].createInstance(Ci.nsITimer);
    const done=()=>{
      active.delete(done);timer.cancel();
      try{transport.close(Cr.NS_OK)}catch{}
    };
    try{
      if(!this.socket||active.size>=16||transport.getScriptableSelfAddr().address!==this.host||
         !transport.host.startsWith(this.host.slice(0,this.host.lastIndexOf('.')+1)))return done();
      active.add(done);
      timer.initWithCallback(done,8000,Ci.nsITimer.TYPE_ONE_SHOT);
      const input=transport.openInputStream(0,0,0).QueryInterface(Ci.nsIAsyncInputStream);
      const output=transport.openOutputStream(0,0,0);
      let header='';
      const reader={onInputStreamReady:async stream=>{
        try{
          const n=stream.available();
          if(!n||header.length+n>16384)return done();
          header+=NetUtil.readInputStreamToString(stream,n);
          const end=header.indexOf('\r\n\r\n');
          if(end<0)return stream.asyncWait(reader,0,0,Services.tm.mainThread);
          let body='',status='503 Service Unavailable';
          try{
            const result=await this.respond(header.slice(0,end));
            status=result===null?'403 Forbidden':'200 OK';
            body=result||'';
          }catch{}
          if(!active.has(done))return;
          const source=Cc['@mozilla.org/io/string-input-stream;1'].createInstance(Ci.nsIStringInputStream);
          source.setByteStringData('HTTP/1.1 '+status+'\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: '+body.length+'\r\n\r\n'+body);
          NetUtil.asyncCopy(source,output,done);
        }catch{done()}
      }};
      input.asyncWait(reader,0,0,Services.tm.mainThread);
    }catch{done()}
  }
}
// Trigger the normal update path for this extension only. The LAN never supplies a URL.
async function checkOwnUpdate(){
  const {AddonManager:am}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  const addon=await am.getAddonByID('tbfilter-lan@local.invalid');
  if(!addon?.isActive||!am.updateEnabled||!am.shouldAutoUpdate(addon))return 'disabled';
  const base='https://raw.githubusercontent.com/temosy/thunderbird-filter-sync/updates/';
  return new Promise(resolve=>{
    let available=false,done=false;
    const timer=Cc['@mozilla.org/timer;1'].createInstance(Ci.nsITimer);
    function finish(state){
      if(done)return;
      done=true;
      timer.cancel();
      resolve(state);
    }
    timer.initWithCallback(()=>finish(available?'pending':'failed'),45000,Ci.nsITimer.TYPE_ONE_SHOT);
    try{
      addon.findUpdates({
        onUpdateAvailable(current,install){
          if(done)return;
          available=true;
          try{
            if(current.id!==addon.id||!/^\d+\.\d+\.\d+$/.test(install.version)||
               Services.vc.compare(install.version,current.version)<=0||
               install.sourceURI.spec!==base+'v'+install.version+'/TBFilterSync.xpi')return finish('failed');
            if(!am.updateEnabled||!am.shouldAutoUpdate(current))return finish('disabled');
            // Preserve Thunderbird's own permission prompts and enterprise restrictions.
            if(typeof am.updatePromptHandler!=='function')return finish('failed');
            install.promptHandler=info=>am.updatePromptHandler(info);
            install.addListener({
              onDownloadFailed:()=>finish('failed'),onInstallFailed:()=>finish('failed'),
              onInstallCancelled:()=>finish('denied'),onDownloadCancelled:()=>finish('denied'),
              onInstallEnded:()=>finish('pending'),onInstallPostponed:()=>finish('pending')
            });
            Promise.resolve(install.install()).then(()=>finish('pending'),()=>finish('failed'));
          }catch{finish('failed')}
        },
        onUpdateFinished(current,error){
          if(!available)finish(error===am.UPDATE_STATUS_NO_ERROR?'current':'failed');
        }
      },am.UPDATE_WHEN_PERIODIC_UPDATE);
    }catch{finish('failed')}
  });
}

this.publisher=class extends ExtensionCommon.ExtensionAPI{
  onShutdown(){this.listener?.close();this.listener=null}
  getAPI(context){
    return {publisher:{
      onReport:new ExtensionCommon.EventManager({
        context,name:'publisher.onReport',
        register:fire=>{
          this.reportEvent=fire;
          return ()=>{if(this.reportEvent===fire)this.reportEvent=null};
        }
      }).api(),
      checkOwnUpdate,
      applyAccount:async data=>{
        const {item,known,remove,verify}=JSON.parse(data);
        if(verify)return verifyAccount(item,known)?'match':'different';
        if(remove){
          const a=Array.from(manager.accounts).find(a=>a.key===known.account);
          ensure(known.created&&a?.incomingServer?.type==='imap'&&a.incomingServer.key===known.server&&
            a.defaultIdentity?.email===known.email&&a.identities.length===1&&a.key!==manager.defaultAccount?.key,
            '既定または変更済みのアカウントは手動で確認してください。');
          manager.removeAccount(a,false);
          manager.saveAccountInfo();
          return '{}';
        }
        return JSON.stringify(syncOne(item,known));
      },
      previousActive:async()=>{
        const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
        const previous=await AddonManager.getAddonByID('tbfilter-publisher@local.invalid');
        return Boolean(previous?.isActive);
      },
      accounts:async()=>servers().map(s=>({key:s.key,name:s.prettyName,uri:s.rootFolder.URI})),
      stop:async()=>this.onShutdown(),
      start:async config=>{
        try{
          const {account,uri,host,code,share}=JSON.parse(config);
          if(!validIP(host)||!/^[0-9a-f]{32}$/.test(code))throw Error('IP またはコードを確認してください。');
          const server=servers().find(s=>s.key===account&&s.rootFolder.URI===uri);
          if(!server)throw Error('IMAP アカウントを選び直してください。');
          const count=share?.rules===false?0:(await rules(server)).length;
          const summary=exportSelected(share);
          if(!this.listener?.socket||this.config!==config){
            const respond=await responder(code,server,host,share,async data=>{
              if(!this.reportEvent||!this.listener?.socket||this.config!==config)throw Error('inactive');
              return this.reportEvent.async(JSON.stringify(data));
            });
            this.onShutdown();
            this.listener=new Listener(host,respond);
            this.config=config;
          }
          return '配信中　'+host+':'+port+'　移動ルール '+count+' 件　設定 '+summary.items.length+' 件'+
            (summary.errors.length?'　要確認 '+summary.errors.join(' / '):'');
        }catch(e){this.onShutdown();return '配信保留　'+e.message}
      }
    }};
  }
};

// Account transport is opt-in. Never serialize a Thunderbird object, preference
// subtree, login, OAuth token, filesystem path or arbitrary server attribute.
const manager=PublisherMail.accounts;
const outgoing=PublisherMail.outgoingServer||PublisherMail.smtp;
const folderFields=[
  ['fccFolderURI','fccFolder','fccFolderPickerMode','Sent'],
  ['draftsFolderURI','draftFolder','draftsFolderPickerMode','Drafts'],
  ['templatesFolderURI','stationeryFolder','templatesFolderPickerMode','Templates']
];
const hostOf=s=>String(s.hostname??s.hostName).toLowerCase();
const userOf=s=>s.username??s.userName;
const ensure=(ok,msg='同期する設定の形式を確認してください。')=>{if(!ok)throw Error(msg)};
const clean=(s,n=512)=>typeof s==='string'&&s.length<=n&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s);
const mailbox=s=>clean(s)&&/^[^\s@<>,;]+@[^\s@<>,;]+$/.test(s);
function endpoint(s){
  return {host:hostOf(s),user:userOf(s)||'',port:s.port,security:s.socketType,auth:s.authMethod};
}
function validateEndpoint(e,imap){
  ensure(e&&clean(e.host,253)&&/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(e.host)&&
    !e.host.includes('..')&&clean(e.user)&&(!imap||e.user)&&Number.isInteger(e.port)&&
    (e.port>=1||(!imap&&e.port===0))&&e.port<=65535);
  ensure([2,3].includes(e.security),'SSL/TLS または STARTTLS が必要です。');
  ensure([3,4,5,6,10].includes(e.auth)||(!imap&&e.auth===1),'未対応の認証方式です。');
}
function smtpFor(id){
  const server=id.smtpServerKey?outgoing.getServerByKey(id.smtpServerKey):outgoing.defaultServer;
  if(!server||(server.type&&server.type!=='smtp'))return null;
  return endpoint(server.QueryInterface(Ci.nsISmtpServer));
}
function exportAccount(server,share){
  const account=manager.findAccountForServer(server);
  const id=account?.defaultIdentity;
  ensure(id&&mailbox(id.email),'既定の差出人を確認してください。');
  const data={key:server.key,imap:endpoint(server),label:server.prettyName,email:id.email,
    check:server.doBiff,minutes:server.biffMinutes,startup:server.getBoolValue('login_at_startup')};
  if(share.smtp){
    data.smtp=smtpFor(id);
    ensure(data.smtp,'SMTP サーバーを確認してください。');
  }
  if(share.sender){
    data.sender={name:id.fullName||'',reply:id.replyTo||''};
    if(!id.attachSignature){
      const text=id.htmlSigText||'';
      // HTML from another machine must not reference a local file or remote content.
      data.sender.signature=id.htmlSigFormat
        ?{text:Cc['@mozilla.org/parserutils;1'].getService(Ci.nsIParserUtils).convertToPlainText(text,0,0),html:false}
        :{text,html:false};
    }
  }
  if(share.folders){
    const prefix=server.rootFolder.URI+'/';
    data.folders={};
    for(const [field,legacy] of folderFields){
      const uri=id[field]??id[legacy];
      if(uri?.startsWith(prefix))data.folders[field]=uri.slice(prefix.length);
    }
    data.fcc=id.doFcc;
  }
  validateAccount(data);
  return data;
}
function validateAccount(d){
  ensure(/^server\d+$/.test(d.key)&&mailbox(d.email)&&clean(d.label)&&
    typeof d.check==='boolean'&&typeof d.startup==='boolean'&&Number.isInteger(d.minutes)&&
    d.minutes>=0&&d.minutes<=525600);
  validateEndpoint(d.imap,true);
  if(d.smtp)validateEndpoint(d.smtp,false);
  if(d.sender){
    ensure(clean(d.sender.name)&&(!d.sender.reply||mailbox(d.sender.reply)));
    const sig=d.sender.signature;
    if(sig)ensure(typeof sig.text==='string'&&sig.text.length<=65536&&sig.html===false&&
      !sig.text.includes('\0'),'署名のサイズまたは形式を確認してください。');
  }
  if(d.folders){
    ensure(typeof d.fcc==='boolean');
    for(const v of Object.values(d.folders)){
      ensure(clean(v,2048)&&v.split('/').every(p=>p&&!['.','..'].includes(decodeURIComponent(p))&&
        !/[\\/?#\x00-\x1f]/.test(decodeURIComponent(p))),'フォルダーの指定を確認してください。');
    }
  }
}
function exportSelected(share){
  const items=[],removed=[],errors=[],blocked=[];
  for(const entry of share?.selected||[]){
    const server=servers().find(s=>s.key===entry.key);
    if(!server){
      if(share.deletion)removed.push(entry.key);
      continue;
    }
    if(server.rootFolder.URI!==entry.uri){blocked.push(entry.key);errors.push('配信対象を選び直してください。');continue}
    try{items.push(exportAccount(server,share))}
    catch(e){blocked.push(entry.key);errors.push(server.prettyName+'　'+e.message)}
  }
  return {items,removed,errors,blocked};
}
function findAccount(d){
  const matches=servers().filter(s=>hostOf(s)===d.imap.host&&userOf(s)===d.imap.user);
  ensure(matches.length<=1,'同じ IMAP 接続先が複数あります。');
  const account=matches.length?manager.findAccountForServer(matches[0]):null;
  if(account)ensure(account.defaultIdentity?.email?.toLowerCase()===d.email.toLowerCase(),
    '既存の差出人が異なるため保留しました。');
  else ensure(!matches.length&&!Array.from(manager.accounts).some(a=>
    Array.from(a.identities).some(id=>id.email?.toLowerCase()===d.email.toLowerCase())),
    '同じメールアドレスの別アカウントがあります。');
  return account;
}
function syncOne(d,known){
  validateAccount(d);
  let account=findAccount(d);
  if(known)ensure(account?.incomingServer.key===known.server&&account.key===known.account,
    '子機で削除または変更されました。子機で同期を停止し、再度ペアリングしてください。');
  const fresh=!account;

  const undo=[],created=[];
  function set(obj,k,value){
    const old=obj[k];
    if(old===value)return;
    undo.push(()=>{obj[k]=old});
    obj[k]=value;
  }
  try{
    let smtp=null;
    if(d.smtp){
      const spec=d.smtp;
      smtp=Array.from(outgoing.servers).filter(s=>!s.type||s.type==='smtp')
        .map(s=>s.QueryInterface(Ci.nsISmtpServer)).find(s=>{
          const e=endpoint(s);
          return Object.keys(e).every(k=>e[k]===spec[k]);
        });
      if(!smtp){
        const out=PublisherMail.outgoingServer?outgoing.createServer('smtp'):outgoing.createServer();
        created.push(()=>outgoing.deleteServer(out));
        smtp=out.QueryInterface(Ci.nsISmtpServer);
        smtp.hostname=spec.host;smtp.username=spec.user;smtp.socketType=spec.security;
        smtp.authMethod=spec.auth;smtp.port=spec.port;
        smtp.description=spec.host;
      }
    }
    const e=d.imap;
    const server=fresh?manager.createIncomingServer(e.user,e.host,'imap'):account.incomingServer;
    if(fresh)created.push(()=>manager.removeIncomingServer(server,false));
    const id=fresh?manager.createIdentity():account.defaultIdentity;
    if(fresh){id.email=d.email;id.valid=true}
    set(server,'socketType',e.security);set(server,'port',e.port);set(server,'authMethod',e.auth);
    set(server,'prettyName',d.label);set(server,'biffMinutes',d.minutes);set(server,'doBiff',d.check);
    const startup=server.getBoolValue('login_at_startup');
    if(startup!==d.startup){
      undo.push(()=>server.setBoolValue('login_at_startup',startup));
      server.setBoolValue('login_at_startup',d.startup);
    }
    if(smtp)set(id,'smtpServerKey',smtp.key);
    if(d.sender){
      set(id,'fullName',d.sender.name);set(id,'replyTo',d.sender.reply||'');
      const sig=d.sender.signature;
      if(sig&&!id.attachSignature){
        set(id,'htmlSigFormat',sig.html);
        set(id,'htmlSigText',sig.text);
      }
    }
    for(const [field,legacy,mode,standard] of folderFields){
      const relative=d.folders?.[field]||(fresh?standard:null);
      if(!relative)continue;
      set(id,field in id?field:legacy,server.rootFolder.URI+'/'+relative);
      set(id,mode,relative===standard?0:1);
    }
    if(d.folders)set(id,'doFcc',d.fcc);
    if(fresh){
      server.valid=true;
      if(!Array.from(manager.allServers).some(s=>s.type==='none'))manager.createLocalMailAccount();
      account=manager.createAccount();
      created[created.length-1]=()=>manager.removeAccount(account,false);
      account.addIdentity(id);
      account.incomingServer=server;
      if(!manager.defaultAccount&&server.canBeDefaultServer)manager.defaultAccount=account;
    }
    if(fresh||undo.length||created.length){
      manager.saveAccountInfo();
      Services.prefs.savePrefFile(null);
    }
    return {server:server.key,account:account.key,created:fresh||!!known?.created,email:d.email};
  }catch(e){
    for(const revert of [...undo.reverse(),...created.reverse()])try{revert()}catch{}
    throw e;
  }
}

// Resolve compact results against the exact account order issued with this ticket.
// A legacy report only has an aggregate result. Never infer per-account success from it.
function readSyncReport(context,data){
  if(!['ok','off','error'].includes(data.rules)||context.rules===(data.rules==='off'))return null;
  const r=data.settingsReport;
  if(!r||typeof r.states!=='string'||r.states.length!==context.keys.length||
    !/^[SPED]*$/.test(r.states)||!Number.isInteger(r.deletions)||r.deletions<0||
    r.deletions>context.removed||!Number.isInteger(r.removeErrors)||r.removeErrors<0||
    r.removeErrors>r.deletions)return {rules:data.rules,invalid:true,accounts:[]};
  const accounts=context.keys.map((key,i)=>({key,state:r.states[i]}));
  for(const key of context.blocked)accounts.push({key,state:'B'});
  return {rules:data.rules,enabled:context.enabled,accounts,deletions:r.deletions,removeErrors:r.removeErrors};
}
function verifyAccount(item,known){
  const server=servers().find(s=>s.key===known.server);
  if(!server||manager.findAccountForServer(server)?.key!==known.account)return false;
  const actual=exportAccount(server,item);
  // Only compare fields included by the parent. Local folders and optional settings
  // outside the shared subset belong to the child.
  function includesFields(actualValue,expected){
    if(expected===null||typeof expected!=='object')return actualValue===expected;
    return !!actualValue&&Object.keys(expected).every(k=>includesFields(actualValue[k],expected[k]));
  }
  return includesFields(actual,{...item,key:server.key});
}
