import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {homedir,platform} from 'node:os';
import {chmod,mkdir,open,readFile,rename,unlink} from 'node:fs/promises';
import {readdirSync} from 'node:fs';
import {extname,join,resolve} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {app} from './lib/core.mjs';

const staticDir=fileURLToPath(new URL('./public/',import.meta.url));
const security={
 'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
 'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
};
const staticFiles={
 '/':['index.html','text/html; charset=utf-8'], '/main.css':['main.css','text/css; charset=utf-8'],
 '/ui.js':['ui.js','text/javascript; charset=utf-8'], '/mark.webp':['mark.webp','image/webp'], '/favicon.png':['favicon.png','image/png'],
 '/privacy':['privacy.html','text/html; charset=utf-8'], '/terms':['terms.html','text/html; charset=utf-8'],
 '/privacy.html':['privacy.html','text/html; charset=utf-8'], '/terms.html':['terms.html','text/html; charset=utf-8']
};
const logoTypes={'.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'};
for(const file of readdirSync(join(staticDir,'logos'))){
  const type=logoTypes[extname(file)];if(type)staticFiles['/logos/'+file]=['logos/'+file,type];
}
const json=(message,status)=>Response.json({error:{message,type:'invalid_request_error',code:status}},{status});
const base64=b=>Buffer.from(b).toString('base64url');
const unbase64=s=>Buffer.from(s,'base64url');
const SEED_AAD=Buffer.from('Omniroad local seed v1');
const pstat=async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
async function writeFileAtomic(path,data){
  const temp=path+'.'+randomBytes(9).toString('hex')+'.tmp';
  let h;try{h=await open(temp,'wx',0o600);await h.writeFile(JSON.stringify(data),'utf8');await h.sync();await h.close();h=null;await rename(temp,path);}finally{if(h)await h.close().catch(()=>{});await unlink(temp).catch(()=>{});}
}
async function writeBytesAtomic(path,bytes){
  const temp=path+'.'+randomBytes(9).toString('hex')+'.tmp';
  let h;try{h=await open(temp,'wx',0o600);await h.writeFile(bytes);await h.sync();await h.close();h=null;await rename(temp,path);}finally{if(h)await h.close().catch(()=>{});await unlink(temp).catch(()=>{});}
}
// The 32-byte data key encrypts provider credentials. It lives in the profile
// folder next to its own key file, so resetting the owner account never destroys
// the saved provider keys. The owner password protects the dashboard, not the disk.
async function loadSeed(dir){
  const keyPath=join(dir,'key.bin'),seedPath=join(dir,'seed.enc');
  let rawKey=null,rawSeed=null;
  try{rawKey=await readFile(keyPath);}catch(e){if(e.code!=='ENOENT')throw e;}
  try{rawSeed=await readFile(seedPath);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(rawKey&&rawSeed){
    const k=Buffer.from(rawKey.toString('utf8').trim(),'base64url');
    if(k.length!==32)throw new Error('key.bin is not a 32-byte key.');
    const packed=JSON.parse(rawSeed.toString('utf8'));
    const d=createDecipheriv('aes-256-gcm',k,unbase64(packed.iv));d.setAAD(SEED_AAD);d.setAuthTag(unbase64(packed.tag));
    const seed=Buffer.concat([d.update(unbase64(packed.box)),d.final()]);
    if(seed.length!==32)throw new Error('Stored seed is not 32 bytes.');
    return seed;
  }
  if(rawKey||rawSeed)throw new Error('The local profile is incomplete. Delete seed.enc and key.bin together to start over.');
  const k=randomBytes(32),seed=randomBytes(32);
  const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',k,iv);c.setAAD(SEED_AAD);
  const box=Buffer.concat([c.update(seed),c.final()]);
  await writeBytesAtomic(keyPath,Buffer.from(base64(k),'utf8'));
  await writeFileAtomic(seedPath,{v:1,iv:base64(iv),tag:base64(c.getAuthTag()),box:base64(box)});
  return seed;
}
function storage(dir){
 const state=join(dir,'state.json');let tail=Promise.resolve();
 return {async get(name){if(name!=='omniroad/state-v1.json')return null;return await pstat(state);},
 async put(name,value,etag){if(name!=='omniroad/state-v1.json')throw new Error('Local store path not supported.');const op=tail.then(async()=>{const previous=await pstat(state);if((previous?.etag??null)!==etag)throw Object.assign(new Error('State changed. Reload and try again.'),{status:409});await writeFileAtomic(state,{etag:randomBytes(16).toString('hex'),value});});tail=op.catch(()=>{});return op;}};
}
function sendResponse(res,response){
 for(const [k,v] of Object.entries(security))res.setHeader(k,v);
 for(const [k,v] of response.headers)res.setHeader(k,v);
 res.writeHead(response.status);
 if(!response.body){res.end();return;}
 const body=Readable.fromWeb(response.body);res.on('close',()=>body.destroy());body.on('error',()=>res.destroy());body.pipe(res);
}
export async function startLocal({port=18765,dataDir=join(homedir(),'.omniroad'),transport}={}){
 const dir=resolve(dataDir);await mkdir(dir,{recursive:true,mode:0o700});if(platform()!=='win32')await chmod(dir,0o700);
 const seed=await loadSeed(dir);
 const store=storage(dir);
 const stateRow=await store.get('omniroad/state-v1.json');
 const bootstrap=stateRow?.value?.owner?null:randomBytes(24).toString('base64url');
 const expiry=Date.now()+15*60_000;
 let origin,host,handler;
 const server=createServer(async (incoming,res)=>{
  try{
   if(incoming.headers.host!==host){sendResponse(res,json('Use the exact 127.0.0.1 address shown in the terminal.',421));return;}
   const target=incoming.url||'/';if(!target.startsWith('/')||target.startsWith('//')||target.includes('\\')){sendResponse(res,json('Invalid request path.',400));return;}
   const path=new URL(target,origin).pathname;
   if(Object.hasOwn(staticFiles,path)&&(incoming.method==='GET'||incoming.method==='HEAD')){
     const [file,type]=staticFiles[path];sendResponse(res,new Response(incoming.method==='HEAD'?null:await readFile(join(staticDir,file)),{headers:{'Content-Type':type}}));return;
   }
   if(!path.startsWith('/dashboard/')&&!path.startsWith('/v1/')){sendResponse(res,json('Route not found.',404));return;}
   if(path==='/dashboard/setup'&&incoming.method==='POST'&&Date.now()>expiry){sendResponse(res,json('The one-time setup link expired. Restart Omniroad to get a fresh one.',403));return;}
   const abort=new AbortController();res.on('close',()=>abort.abort());
   const method=incoming.method;
   const req=new Request(origin+target,{method,headers:incoming.headers,signal:abort.signal,...(['GET','HEAD'].includes(method)?{}:{body:Readable.toWeb(incoming),duplex:'half'})});
   sendResponse(res,await handler(req,path.slice(1)));
  }catch{if(!res.headersSent)sendResponse(res,json('Omniroad could not complete this request.',503));else res.destroy();}
 });
 server.requestTimeout=90_000;server.headersTimeout=10_000;
 await new Promise((ready,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{host=`127.0.0.1:${server.address().port}`;origin='http://'+host;ready();});});
 handler=app({root:base64(seed),origin,store,transport,local:true,setupToken:bootstrap,google:{clientId:process.env.GOOGLE_CLIENT_ID||'',clientSecret:process.env.GOOGLE_CLIENT_SECRET||''}});
 return {server,origin,setupURL:bootstrap?origin+'/#setup='+bootstrap:null,dir};
}
function openBrowser(url){
 const os=platform();let command,args;
 if(os==='win32'){command='rundll32.exe';args=['url.dll,FileProtocolHandler',url];}
 else if(os==='darwin'){command='open';args=[url];}
 else if(process.env.DISPLAY||process.env.WAYLAND_DISPLAY){command='xdg-open';args=[url];}
 if(command){const child=spawn(command,args,{stdio:'ignore',detached:true,windowsHide:true});child.on('error',()=>{});child.unref();}
}
async function main(){
 const s=await startLocal();
 console.log(`Omniroad dashboard: ${s.origin}/\nOpenAI-compatible base URL: ${s.origin}/v1\nFiles: ${s.dir}\nStop with Ctrl+C.`);
 if(s.setupURL)console.log(`First run: open this private, one-time link and create your owner account (expires in 15 minutes):\n${s.setupURL}`);
 if(!process.argv.includes('--no-open'))openBrowser(s.setupURL||s.origin+'/');
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)main().catch(e=>{console.error(e.code==='EADDRINUSE'?'Omniroad is already running, or port 18765 is occupied. Check http://127.0.0.1:18765/.':'Could not start Omniroad. Check that your user can read and write its .omniroad folder.');process.exitCode=1;});
