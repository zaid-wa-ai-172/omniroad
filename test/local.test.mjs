import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {request} from 'node:http';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {startLocal} from '../local.mjs';

const execFileAsync=promisify(execFile);
const root=fileURLToPath(new URL('../',import.meta.url));
async function stop(s){s.server.closeAllConnections();await new Promise(resolve=>s.server.close(resolve));}
const secret=()=>randomBytes(28).toString('base64url');
function fixture(){const requests=[];const transport=async(url,o)=>{requests.push({url,...o});if(url.endsWith('/models'))return Response.json({data:[{id:'test-model'}]});const p=JSON.parse(o.body);if(p.stream)return new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n'+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});return Response.json({choices:[{message:{content:'hello'}}]});};return {requests,transport};}
function helpers(s){
 const send=(route,{body,cookie,token,origin=s.origin}={})=>fetch(s.origin+route,{method:body===undefined?'GET':'POST',headers:{Origin:origin,...(body===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 const cookieFrom=r=>r.headers.get('set-cookie')?.split(';')[0];
 return {send,cookieFrom};
}
const mode=async p=>(await stat(p)).mode&0o777;

test('loopback owner account, session, restart and reset keep provider keys',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'omniroad-test-'));
 const password='local-owner-password-1',email='owner@example.com',providerKey='fixture_'+secret();
 const {requests,transport}=fixture();
 let s=await startLocal({port:0,dataDir,transport});
 t.after(async()=>{await stop(s);await rm(dataDir,{recursive:true,force:true});});
 a.equal(s.server.address().address,'127.0.0.1');
 a.match(await (await fetch(s.origin)).text(),/One API Key\./);
 const logo=await fetch(s.origin+'/logos/groq.png');a.equal(logo.status,200);a.match(logo.headers.get('content-type'),/image\/png/);
 let {send,cookieFrom}=helpers(s);

 let r=await send('/dashboard/session');
 a.deepEqual(await r.json(),{local:true,needsSetup:true,signedIn:false,email:null,lockedFor:0,googleEnabled:false,googleEmail:null});
 a.equal((await send('/v1/models')).status,401);
 a.equal((await send('/dashboard/state')).status,401);
 const observedHostStatus=await new Promise((resolve,reject)=>{const x=request(s.origin,{headers:{Host:'example.net'}},resp=>{resp.resume();resolve(resp.statusCode);});x.on('error',reject);x.end();});
 a.equal(observedHostStatus,421);

 const code=new URL(s.setupURL).hash.slice(7);
 r=await send('/dashboard/setup',{origin:'https://example.net',body:{code,email,password,consent:true}});a.equal(r.status,403);
 r=await send('/dashboard/setup',{body:{code:'wrong-code-wrong-code',email,password}});a.equal(r.status,403);
 r=await send('/dashboard/setup',{body:{code,email,password:'short'}});a.equal(r.status,400);
 r=await send('/dashboard/setup',{body:{code,email,password,consent:true}});
 a.equal(r.status,200);a.match(r.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);let cookie=cookieFrom(r);a.ok(cookie);
 r=await send('/dashboard/setup',{body:{code,email,password,consent:true}});a.equal(r.status,403);
 r=await send('/dashboard/login',{body:{email,password:'wrong-password-1'}});a.equal(r.status,401);
 r=await send('/dashboard/login',{body:{email,password}});a.equal(r.status,200);cookie=cookieFrom(r);

 r=await send('/dashboard/provider',{cookie,body:{action:'save',kind:'openai',slug:'test-provider',key:providerKey}});a.equal(r.status,200);a.ok(!JSON.stringify(await r.json()).includes(providerKey));
 r=await send('/dashboard/provider',{cookie,body:{action:'enable',slug:'test-provider',enabled:true}});a.equal(r.status,200);
 r=await send('/dashboard/gateway',{cookie,body:{action:'rotate'}});a.equal(r.status,200);
 const {newGatewayKey:token,limits}=await r.json();a.deepEqual(limits,{daily:null,output:null});

 const stateRaw=await readFile(join(dataDir,'state.json'),'utf8'),stored=JSON.parse(stateRaw).value;
 a.equal(stored.owner.email,email);
 for(const value of [password,providerKey,token])a.ok(!stateRaw.includes(value),'state must not hold plaintext secrets');
 a.equal(await mode(join(dataDir,'key.bin')),0o600);
 a.equal(await mode(join(dataDir,'seed.enc')),0o600);

 a.equal((await send('/v1/models',{token})).status,200);
 const body={model:'test-provider/test-model',messages:[{role:'user',content:'hello'}],max_completion_tokens:4096};
 for(let i=0;i<27;i++)a.equal((await send('/v1/chat/completions',{token,body})).status,200);
 a.equal(JSON.parse(requests.at(-1).body).max_completion_tokens,4096);
 r=await send('/v1/chat/completions',{token,body:{...body,stream:true}});a.match(await r.text(),/test-provider\/test-model[\s\S]*\[DONE\]/);

 await stop(s);s=await startLocal({port:0,dataDir,transport});({send,cookieFrom}=helpers(s));
 a.equal(s.setupURL,null);
 a.equal((await (await send('/dashboard/session')).json()).needsSetup,false);
 r=await send('/dashboard/login',{body:{email,password}});a.equal(r.status,200);cookie=cookieFrom(r);
 const after=await (await send('/dashboard/state',{cookie})).json();
 a.equal(after.account.email,email);a.equal(after.providers[0].models[0].gatewayId,'test-provider/test-model');
 a.equal((await send('/v1/models',{token})).status,200);

 const reset=await execFileAsync(process.execPath,['reset-owner.mjs'],{cwd:root,env:{...process.env,OMNIROAD_DIR:dataDir}});
 a.match(reset.stdout,/1 provider connection/);
 a.equal((await send('/dashboard/state',{cookie})).status,401,'reset must end the old session');

 await stop(s);s=await startLocal({port:0,dataDir,transport});({send,cookieFrom}=helpers(s));
 a.ok(s.setupURL,'a reset profile offers a fresh setup link');
 a.equal((await (await send('/dashboard/session')).json()).needsSetup,true);
 const models=await (await send('/v1/models',{token})).json();
 a.equal(models.data[0].id,'test-provider/test-model','provider keys survive a reset');
 const code2=new URL(s.setupURL).hash.slice(7);
 r=await send('/dashboard/setup',{body:{code:code2,email:'new@example.com',password:'another-local-password',consent:true}});a.equal(r.status,200);
 const st2=JSON.parse(await readFile(join(dataDir,'state.json'),'utf8')).value;
 a.equal(st2.owner.email,'new@example.com');a.equal(st2.providers.length,1);
});
