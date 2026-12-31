'use strict';
const fs=require('node:fs'),http=require('node:http'),crypto=require('node:crypto');
const cfg=require('./config.json');
const code=fs.readFileSync(__dirname+'/code','utf8').trim();
if(!/^[0-9a-f]{32}$/.test(code)) throw Error('invalid pairing key');
const secret=Buffer.from(code,'hex');
if(!require('node:net').isIPv4(cfg.host)||
   !/^imap:\/\/[^@/]+@[^/]+\/$/.test(cfg.uri)) throw Error('invalid config');
const network=cfg.host.slice(0,cfg.host.lastIndexOf('.')+1);
const derive=label=>crypto.createHmac('sha256',secret).update('tb-sync-1/'+label).digest();
const auth=derive('request'),key=derive('response');
function rules(){
  const raw=fs.readFileSync(cfg.source,'utf8').replaceAll('\r\n','\n');
  const [head,...blocks]=raw.split(/(?=^name=")/m);
  if(!/^version="9"\nlogging="(yes|no)"\n+$/.test(head)) throw Error('format');
  const result=[];
  for(const block of blocks){
    if(!/\ncondition="[^\n]+"\n+$/.test(block)) throw Error('incomplete');
    const actions=block.match(/^action=.*$/gm)||[];
    if(actions.length===1 && actions[0]==='action="Move to folder"' &&
       block.includes('\nactionValue="'+cfg.uri)) result.push(block.trimEnd());
  }
  return Buffer.from(JSON.stringify(result));
}
const server=http.createServer((req,res)=>{
  const fail=()=>{res.writeHead(403,{'Connection':'close'});res.end()};
  const proof=req.headers['x-tb-auth']||'';
  const nonce=req.headers['x-tb-challenge']||'';
  if(req.method!=='GET'||req.url!=='/v1'||req.headers.host!==cfg.host+':49638'||
     !/^[a-f0-9]{64}$/.test(proof)||!/^[a-f0-9]{48}$/.test(nonce)||
     !crypto.timingSafeEqual(Buffer.from(proof,'hex'),crypto.createHmac('sha256',auth).update(nonce).digest()))return fail();
  try{
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(Buffer.from(nonce));
    const data=Buffer.concat([iv,cipher.update(rules()),cipher.final(),cipher.getAuthTag()]);
    res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store','Connection':'close'});
    res.end(data);
  }catch{res.writeHead(503);res.end()}
});
server.on('connection',socket=>{if(!socket.remoteAddress.startsWith(network))socket.destroy()});
server.setTimeout(8000,s=>s.destroy());
server.listen(49638,cfg.host);
