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
  const raw=(await IOUtils.readUTF8(rulesFile(server))).replaceAll('\r\n','\n');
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
async function responder(code,server,host){
  const win=Services.appShell.hiddenDOMWindow;
  const crypto=win.crypto,subtle=crypto.subtle,enc=s=>new win.TextEncoder().encode(s);
  const bytes=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
  const hmac={name:'HMAC',hash:'SHA-256'};
  const root=await subtle.importKey('raw',bytes(code),hmac,false,['sign']);
  const derive=label=>subtle.sign('HMAC',root,enc('tb-sync-1/'+label));
  const auth=await subtle.importKey('raw',await derive('request'),hmac,false,['verify']);
  const key=await subtle.importKey('raw',await derive('response'),'AES-GCM',false,['encrypt']);
  return async function respond(header){
    const [request,...lines]=header.split('\r\n');
    const headers=new Map();
    for(const line of lines){
      const index=line.indexOf(':'),name=line.slice(0,index).toLowerCase();
      if(index<1||headers.has(name))return null;
      headers.set(name,line.slice(index+1).trim());
    }
    const nonce=headers.get('x-tb-challenge')||'',proof=headers.get('x-tb-auth')||'';
    if(request!=='GET /v1 HTTP/1.1'||headers.get('host')!==host+':'+port||
       !/^[a-f0-9]{48}$/.test(nonce)||!/^[a-f0-9]{64}$/.test(proof)||
       !(await subtle.verify('HMAC',auth,bytes(proof),enc(nonce))))return null;
    const data=enc(JSON.stringify(await rules(server)));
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
this.publisher=class extends ExtensionCommon.ExtensionAPI{
  onShutdown(){this.listener?.close();this.listener=null}
  getAPI(){
    return {publisher:{
      previousActive:async()=>{
        const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
        const previous=await AddonManager.getAddonByID('tbfilter-publisher@local.invalid');
        return Boolean(previous?.isActive);
      },
      accounts:async()=>servers().map(s=>({key:s.key,name:s.prettyName,uri:s.rootFolder.URI})),
      legacy:async()=>{
        // Migration is limited to this user's previous per-machine publisher directory.
        try{
          const dir=Services.dirsvc.get('Home',Ci.nsIFile);
          for(const name of ['Library','Application Support','TBFilterSync'])dir.append(name);
          const read=name=>{const f=dir.clone();f.append(name);return IOUtils.readUTF8(f.path)};
          const cfg=JSON.parse(await read('config.json'));
          const server=servers().find(s=>rulesFile(s)===cfg.source);
          if(server&&validIP(cfg.host))return {account:server.key,uri:server.rootFolder.URI,host:cfg.host,code:(await read('code')).trim()};
        }catch{}
        return null;
      },
      stop:async()=>this.onShutdown(),
      start:async config=>{
        try{
          const {account,uri,host,code}=JSON.parse(config);
          if(!validIP(host)||!/^[0-9a-f]{32}$/.test(code))throw Error('IP またはコードを確認してください。');
          const server=servers().find(s=>s.key===account&&s.rootFolder.URI===uri);
          if(!server)throw Error('IMAP アカウントを選び直してください。');
          const count=(await rules(server)).length;
          if(!this.listener?.socket||this.config!==config){
            const respond=await responder(code,server,host);
            this.onShutdown();
            this.listener=new Listener(host,respond);
            this.config=config;
          }
          return '配信中　'+host+':'+port+'　移動ルール '+count+' 件';
        }catch(e){return '配信保留　'+e.message}
      }
    }};
  }
};
