import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {createCipheriv,createDecipheriv,createHash,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {homedir,platform} from 'node:os';
import {chmod,mkdir,open,readFile,rename,unlink} from 'node:fs/promises';
import {readdirSync} from 'node:fs';
import {dirname,extname,join,resolve} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {app} from './lib/core.mjs';

const scryptAsync=promisify(scrypt);
const staticDir=fileURLToPath(new URL('./public/',import.meta.url));
const security={
 'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
 'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
};
const staticFiles={
 '/':['index.html','text/html; charset=utf-8'], '/main.css':['main.css','text/css; charset=utf-8'],
 '/ui.js':['ui.js','text/javascript; charset=utf-8'], '/mark.webp':['mark.webp','image/webp'], '/favicon.png':['favicon.png','image/png']
};
const logoTypes={'.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'};
for(const file of readdirSync(join(staticDir,'logos'))){
  const type=logoTypes[extname(file)];if(type)staticFiles['/logos/'+file]=['logos/'+file,type];
}
const json=(message,status)=>Response.json({error:{message,type:'invalid_request_error',code:status}},{status});
const hash=v=>createHash('sha256').update(v).digest();
const eq=(a,b)=>timingSafeEqual(hash(a),hash(b));
const base64=b=>Buffer.from(b).toString('base64url');
const unbase64=s=>Buffer.from(s,'base64url');
const keyFor=(password,salt)=>scryptAsync(password,salt,32,{N:65536,r:8,p:1,maxmem:96*1024*1024});
const goodPassword=s=>typeof s==='string'&&s.length>=14&&s.length<=256;
const pstat=async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
async function writeFileAtomic(path,data){
  const temp=path+'.'+randomBytes(9).toString('hex')+'.tmp';
  let h;try{h=await open(temp,'wx',0o600);await h.writeFile(JSON.stringify(data),'utf8');await h.sync();await h.close();h=null;await rename(temp,path);}finally{if(h)await h.close().catch(()=>{});await unlink(temp).catch(()=>{});}
}
async function wrap(root,password){const salt=randomBytes(16),iv=randomBytes(12),derived=await keyFor(password,salt);try{const c=createCipheriv('aes-256-gcm',derived,iv);c.setAAD(Buffer.from('Omniroad local profile v1'));const ct=Buffer.concat([c.update(root),c.final()]);return {v:1,salt:base64(salt),iv:base64(iv),tag:base64(c.getAuthTag()),box:base64(ct)};}finally{derived.fill(0);}}
async function unwrap(p,password){if(p?.v!==1||!goodPassword(password))return null;const derived=await keyFor(password,unbase64(p.salt));try{const d=createDecipheriv('aes-256-gcm',derived,unbase64(p.iv));d.setAAD(Buffer.from('Omniroad local profile v1'));d.setAuthTag(unbase64(p.tag));const seed=Buffer.concat([d.update(unbase64(p.box)),d.final()]);return seed.length===32?seed:null;}catch{return null;}finally{derived.fill(0);}}
async function smallBody(req){if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')||''))return null;const reader=req.body?.getReader();if(!reader)return null;const chunks=[];let bytes=0;try{for(;;){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>4096){reader.cancel().catch(()=>{});return null;}chunks.push(Buffer.from(value));}const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));return v&&!Array.isArray(v)&&typeof v==='object'?v:null;}catch{return null;}finally{reader.releaseLock();}}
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
 const profilePath=join(dir,'profile.json');let profile=await pstat(profilePath);
 const store=storage(dir);
 let origin,host,engine,busy=false,failedAt=0;
 let bootstrap=profile?null:randomBytes(24).toString('base64url');const expiry=Date.now()+15*60_000;
 const onRequest=async(req,route)=>{
   if(route==='dashboard/local-mode'&&req.method==='GET')return Response.json({local:true,needsSetup:!profile,locked:!engine});
   if((route==='dashboard/setup'||route==='dashboard/login')&&req.method==='POST'&&(route.endsWith('/setup')||!engine)){
     if(req.headers.get('origin')!==origin)return json('Open the Omniroad dashboard directly.',403);
     if(busy||Date.now()-failedAt<900)return json('Wait a second before trying again.',429);
     if(route.endsWith('/setup')&&(profile||!bootstrap))return json('This local profile is already set up.',409);
     if(route.endsWith('/login')&&!profile)return json('Complete first-time setup from the terminal link.',403);
     busy=true;
     try{
       const data=await smallBody(req);if(!data)return json('Send a short JSON object.',400);
       if(route.endsWith('/setup')&&(typeof data.code!=='string'||Date.now()>expiry||!eq(data.code,bootstrap))){failedAt=Date.now();return json('Setup link expired or invalid. Restart Omniroad to get a fresh link.',403);}
       if(!goodPassword(data.passphrase)){failedAt=Date.now();return json(route.endsWith('/setup')?'Choose a passphrase from 14 to 256 characters.':'Passphrase not accepted.',route.endsWith('/setup')?400:401);}
       const seed=profile?await unwrap(profile,data.passphrase):randomBytes(32);
       if(!seed){failedAt=Date.now();return json('Passphrase not accepted.',401);}
       try{
         if(!profile){const next=await wrap(seed,data.passphrase);await writeFileAtomic(profilePath,next);profile=next;bootstrap=null;}
         engine=app({root:base64(seed),verifyPassphrase:async pw=>{const check=await unwrap(profile,pw);if(!check)return false;check.fill(0);return true;},origin,store,transport,local:true});
         // The initiating request already unlocked this profile. Issue the ordinary session with the same passphrase.
         const inner=new Request(origin+'/dashboard/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({passphrase:data.passphrase})});
         return await engine(inner,'dashboard/login');
       }finally{seed.fill(0);}
     }finally{busy=false;}
   }
   if(route==='dashboard/login'&&req.method==='POST'&&engine){
      if(busy||Date.now()-failedAt<900)return json('Wait a second before trying again.',429);
      busy=true;try{const response=await engine(req,route);if(response.status===401)failedAt=Date.now();return response;}finally{busy=false;}
   }
   if(!engine){if(route.startsWith('v1/'))return json('Open your local dashboard and unlock Omniroad first.',423);return json('Sign in to Omniroad.',401);}
   return engine(req,route);
 };
 const server=createServer(async (incoming,res)=>{
  try{
   if(incoming.headers.host!==host){sendResponse(res,json('Use the exact 127.0.0.1 address shown in the terminal.',421));return;}
   const target=incoming.url||'/';if(!target.startsWith('/')||target.startsWith('//')||target.includes('\\')){sendResponse(res,json('Invalid request path.',400));return;}
   const path=new URL(target,origin).pathname;
   if(Object.hasOwn(staticFiles,path)&&(incoming.method==='GET'||incoming.method==='HEAD')){
     const [file,type]=staticFiles[path];sendResponse(res,new Response(incoming.method==='HEAD'?null:await readFile(join(staticDir,file)),{headers:{'Content-Type':type}}));return;
   }
   if(!path.startsWith('/dashboard/')&&!path.startsWith('/v1/')){sendResponse(res,json('Route not found.',404));return;}
   const abort=new AbortController();res.on('close',()=>abort.abort());
   const method=incoming.method;
   const req=new Request(origin+target,{method,headers:incoming.headers,signal:abort.signal,...(['GET','HEAD'].includes(method)?{}:{body:Readable.toWeb(incoming),duplex:'half'})});
   sendResponse(res,await onRequest(req,path.slice(1)));
  }catch{if(!res.headersSent)sendResponse(res,json('Omniroad could not complete this request.',503));else res.destroy();}
 });
 server.requestTimeout=90_000;server.headersTimeout=10_000;
 await new Promise((ready,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{host=`127.0.0.1:${server.address().port}`;origin='http://'+host;ready();});});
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
 if(s.setupURL)console.log(`First run: open this private, one-time link and choose your local passphrase (expires in 15 minutes):\n${s.setupURL}`);
 if(!process.argv.includes('--no-open'))openBrowser(s.setupURL||s.origin+'/');
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)main().catch(e=>{console.error(e.code==='EADDRINUSE'?'Omniroad is already running, or port 18765 is occupied. Check http://127.0.0.1:18765/.':'Could not start Omniroad. Check that your user can read and write its .omniroad folder.');process.exitCode=1;});
