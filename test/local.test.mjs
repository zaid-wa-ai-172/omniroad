import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:http';
import {randomBytes} from 'node:crypto';
import {startLocal} from '../local.mjs';

async function stop(s){s.server.closeAllConnections();await new Promise(resolve=>s.server.close(resolve));}
const secret=()=>randomBytes(28).toString('base64url');
function fixture(){const requests=[];const transport=async(url,o)=>{requests.push({url,...o});if(url.endsWith('/models'))return Response.json({data:[{id:'test-model'}]});const p=JSON.parse(o.body);if(p.stream)return new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});return Response.json({choices:[{message:{content:'hello'}}]});};return {requests,transport};}
function helpers(s){
 const send=(route,{body,cookie,token,origin=s.origin}={})=>fetch(s.origin+route,{method:body===undefined?'GET':'POST',headers:{Origin:origin,...(body===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 const cookieFrom=r=>r.headers.get('set-cookie')?.split(';')[0];
 return {send,cookieFrom};
}

test('loopback service bootstraps a separate encrypted profile, removes hosted caps, and unlocks after restart',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'omniroad-test-'));const passphrase=secret(),providerKey='fixture_'+secret();const {requests,transport}=fixture();
 let s=await startLocal({port:0,dataDir,transport});t.after(async()=>{await stop(s);await rm(dataDir,{recursive:true,force:true});});
 a.equal(s.server.address().address,'127.0.0.1');a.match(await (await fetch(s.origin)).text(),/One API Key\./);const logo=await fetch(s.origin+'/logos/groq.png');a.equal(logo.status,200);a.match(logo.headers.get('content-type'),/image\/png/);
 let {send,cookieFrom}=helpers(s);let r=await send('/dashboard/local-mode');a.deepEqual(await r.json(),{local:true,needsSetup:true,locked:true});
 r=await send('/v1/models');a.equal(r.status,423);
 const observedHostStatus=await new Promise((resolve,reject)=>{const x=request(s.origin,{headers:{Host:'example.net'}},resp=>{resp.resume();resolve(resp.statusCode);});x.on('error',reject);x.end();});a.equal(observedHostStatus,421);
 const code=new URL(s.setupURL).hash.slice(7);
 r=await send('/dashboard/setup',{origin:'https://example.net',body:{passphrase,code}});a.equal(r.status,403);
 r=await send('/dashboard/setup',{body:{passphrase,code}});a.equal(r.status,200);a.match(r.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);let cookie=cookieFrom(r);a.ok(cookie);
 r=await send('/dashboard/setup',{body:{passphrase,code}});a.equal(r.status,409);
 r=await send('/dashboard/provider',{cookie,body:{action:'save',kind:'openai',slug:'test-provider',key:providerKey}});a.equal(r.status,200);a.ok(!JSON.stringify(await r.json()).includes(providerKey));
 r=await send('/dashboard/provider',{cookie,body:{action:'enable',slug:'test-provider',enabled:true}});a.equal(r.status,200);
 r=await send('/dashboard/gateway',{cookie,body:{action:'rotate'}});a.equal(r.status,200);const {newGatewayKey:token,limits}=await r.json();a.deepEqual(limits,{daily:null,output:null});
 const profile=await readFile(join(dataDir,'profile.json'),'utf8'),state=await readFile(join(dataDir,'state.json'),'utf8');
 a.notEqual(JSON.parse(profile).v,undefined);for(const persisted of [profile,state])for(const v of [passphrase,providerKey,token])a.ok(!persisted.includes(v));
 a.equal((await send('/v1/models',{token})).status,200);const body={model:'test-provider/test-model',messages:[{role:'user',content:'hello'}],max_completion_tokens:4096};
 for(let i=0;i<27;i++)a.equal((await send('/v1/chat/completions',{token,body})).status,200);
 a.equal(JSON.parse(requests.at(-1).body).max_completion_tokens,4096);r=await send('/v1/chat/completions',{token,body:{...body,stream:true}});a.match(await r.text(),/test-provider\/test-model[\s\S]*\[DONE\]/);
 await stop(s);s=await startLocal({port:0,dataDir,transport});({send,cookieFrom}=helpers(s));a.equal(s.setupURL,null);
 r=await send('/v1/models',{token});a.equal(r.status,423);r=await send('/dashboard/login',{body:{passphrase}});a.equal(r.status,200);cookie=cookieFrom(r);
 const after=await (await send('/dashboard/state',{cookie})).json();a.equal(after.providers[0].models[0].gatewayId,'test-provider/test-model');a.equal((await send('/v1/models',{token})).status,200);
 r=await send('/dashboard/gateway',{cookie,body:{action:'revoke'}});a.equal(r.status,200);a.equal((await send('/v1/models',{token})).status,401);
});
