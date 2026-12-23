import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {randomBytes} from 'node:crypto';
import {app,customBase,publicAddress} from '../lib/core.mjs';

const origin='https://omniroad.example.net';
const day='2026-12-20T00:00:00Z';
function fixture({google=null,googleUser=null}={}){
 const data=new Map(),up=[];const password='correct-horse-'+randomBytes(6).toString('hex'),email='owner@example.com',setupToken='setup-'+randomBytes(12).toString('hex');
 let serial=0,clock=Date.parse(day);
 const store={async get(k){const row=data.get(k);return row?{...structuredClone(row),body:JSON.stringify(row.value)}:null},async put(k,value,etag,options={}){const current=data.get(k);if((current?.etag??null)!==etag)throw Object.assign(new Error('conflict'),{status:409});data.set(k,{etag:String(++serial),value:structuredClone(value)});}};
 const transport=async(url,init)=>{up.push({url,...init});
  if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'ya29.fixture',token_type:'Bearer'});
  if(url==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json(googleUser||{});
  if(url.includes('/models'))return Response.json({data:[{id:'models/test-chat'},{id:'test-embedding'}]});const params=JSON.parse(init.body);if(params.stream){const text='data: '+JSON.stringify({model:params.model,choices:[{delta:{content:'hello'}}]})+'\n\ndata: [DONE]\n\n';return new Response(new ReadableStream({start(c){c.enqueue(Buffer.from(text.slice(0,21)));c.enqueue(Buffer.from(text.slice(21)));c.close();}}),{headers:{'content-type':'text/event-stream'}});}return Response.json({model:params.model,choices:[{message:{content:'hello'}}]});};
 const run=app({root:randomBytes(32).toString('base64url'),setupToken,origin,store,transport,google,now:()=>clock});
 const req=(path,{auth,body,cookie,csrf=origin}={})=>run(new Request(`${origin}/${path}`,{method:body===undefined?'GET':'POST',headers:{'origin':csrf,...(auth?{authorization:`Bearer ${auth}`} :{}),...(cookie?{'cookie':cookie}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)}),path.split('?')[0]);
 const setup=async()=>{const r=await req('dashboard/setup',{body:{code:setupToken,email,password,consent:true}});a.equal(r.status,200);a.match(r.headers.get('set-cookie'),/Secure; HttpOnly; SameSite=Strict/);return r.headers.get('set-cookie').split(';')[0];};
 const login=async()=>{const r=await req('dashboard/login',{body:{email,password}});a.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];};
 const key='fixture_'+randomBytes(18).toString('hex');
 const connect=async(cookie)=>{const r=await req('dashboard/provider',{cookie,body:{action:'save',kind:'gemini',slug:'gem',key}});a.equal(r.status,200);const j=await r.json();a.equal(j.providers[0].models.length,2);a.ok(!JSON.stringify(j).includes(key));return j;};
 const token=async(cookie)=>{const r=await req('dashboard/gateway',{cookie,body:{action:'rotate'}});a.equal(r.status,200);return (await r.json()).newGatewayKey;};
 return {up,data,email,password,setupToken,req,setup,login,connect,token,key,advance:ms=>{clock+=ms;}};
}
test('owner signup, sign-in and API access stay separate',async()=>{
 const f=fixture();
 a.equal((await f.req('dashboard/state')).status,401);
 const info=await (await f.req('dashboard/session')).json();
 a.deepEqual(info,{local:false,needsSetup:true,signedIn:false,email:null,lockedFor:0,googleEnabled:false});
 a.equal((await f.req('dashboard/login',{body:{email:f.email,password:f.password}})).status,409);
 a.equal((await f.req('dashboard/setup',{body:{code:'wrong-code-wrong-code',email:f.email,password:f.password,consent:true}})).status,403);
 a.equal((await f.req('dashboard/setup',{body:{code:f.setupToken,email:'not-an-email',password:f.password,consent:true}})).status,400);
 a.equal((await f.req('dashboard/setup',{body:{code:f.setupToken,email:f.email,password:'short',consent:true}})).status,400);
 a.equal((await f.req('dashboard/setup',{body:{code:f.setupToken,email:f.email,password:f.password,consent:true},csrf:'https://different.example.net'})).status,403);
 const c=await f.setup();
 a.equal((await f.req('dashboard/login',{body:{email:f.email,password:'wrong-password-xx'}})).status,401);
 a.equal((await f.req('dashboard/login',{body:{email:'other@example.com',password:f.password}})).status,401);
 a.equal((await f.req('dashboard/login',{body:{email:f.email,password:f.password},csrf:'https://different.example.net'})).status,403);
 const session=await (await f.req('dashboard/session',{cookie:c})).json();
 a.equal(session.signedIn,true);a.equal(session.email,f.email);a.equal(session.needsSetup,false);
 a.equal((await f.req('v1/models',{cookie:c})).status,401);
 const t=await f.token(c);
 a.equal((await f.req('dashboard/state',{auth:t})).status,401);
 a.equal((await f.req('dashboard/state',{cookie:c+'q'})).status,401);
 a.equal((await f.req('dashboard/logout',{cookie:c,body:{}})).status,200);
 a.equal((await f.req('dashboard/state',{cookie:c})).status,401,'sign-out must end the session');
});
test('a used setup code cannot be replayed',async()=>{
 const f=fixture();await f.setup();
 const again=await f.req('dashboard/setup',{body:{code:f.setupToken,email:'attacker@example.com',password:'attacker-password-1',consent:true}});
 a.equal(again.status,403);a.match((await again.json()).error.message,/already been used/);
});
test('repeated sign-in failures lock the account, then it recovers',async()=>{
 const f=fixture();const c=await f.setup();
 for(let i=0;i<5;i++)a.equal((await f.req('dashboard/login',{body:{email:f.email,password:'wrong-password-'+i}})).status,401);
 const locked=await f.req('dashboard/login',{body:{email:f.email,password:f.password}});
 a.equal(locked.status,429);a.match((await locked.json()).error.message,/Try again in \d+ seconds/);
 f.advance(31_000);
 a.equal((await f.req('dashboard/login',{body:{email:f.email,password:f.password}})).status,200);
 a.equal((await f.req('dashboard/state',{cookie:c})).status,200);
});
test('provider catalogue, encrypted state, namespaced model IDs, quota, streaming, rotate, revoke',async()=>{const f=fixture(),c=await f.setup();await f.connect(c);let t=await f.token(c);const s=[...f.data.values()][0].value;a.notEqual(s.providers[0].box,f.key);a.ok(!JSON.stringify(s).includes(f.key));a.ok(!JSON.stringify(s).includes(t));const models=(await (await f.req('v1/models',{auth:t})).json()).data;a.deepEqual(models.map(m=>[m.id,m.chat_supported,m.chat_enabled]),[['gem/test-chat',true,false],['gem/test-embedding',false,false]]);const body={model:'gem/test-chat',messages:[{role:'user',content:'hi'}]};a.equal((await f.req('v1/chat/completions',{auth:t,body})).status,403);a.equal((await f.req('dashboard/provider',{cookie:c,body:{action:'enable',slug:'gem',enabled:true}})).status,200);const chat=await f.req('v1/chat/completions',{auth:t,body});a.equal(chat.status,200);a.equal((await chat.json()).model,'gem/test-chat');a.equal(JSON.parse(f.up.at(-1).body).model,'test-chat');a.equal(f.up.at(-1).headers.Authorization,`Bearer ${f.key}`);const streamed=await f.req('v1/chat/completions',{auth:t,body:{...body,stream:true}});a.match(streamed.headers.get('content-type'),/event-stream/);a.match(await streamed.text(),/gem\/test-chat[\s\S]*\[DONE\]/);a.equal((await f.req('v1/chat/completions',{auth:t,body:{...body,max_tokens:4096}})).status,400);for(let i=0;i<23;i++)a.equal((await f.req('v1/chat/completions',{auth:t,body})).status,200);a.equal((await f.req('v1/chat/completions',{auth:t,body})).status,429);const old=t;t=await f.token(c);a.equal((await f.req('v1/models',{auth:old})).status,401);a.equal((await f.req('v1/models',{auth:t})).status,200);a.equal((await f.req('dashboard/gateway',{cookie:c,body:{action:'revoke'}})).status,200);a.equal((await f.req('v1/models',{auth:t})).status,401);});
test('custom URL parsing and DNS policy restrict custom connections to public HTTPS',()=>{a.equal(customBase('https://api.provider.net/v1/'),'https://api.provider.net/v1');for(const u of ['http://provider.net/v1','https://provider.net:8443','https://admin@provider.net','https://provider.net/v1?q=1','https://127.0.0.1/v1','https://internal.local/v1','https://provider.net/%2f/v1'])a.throws(()=>customBase(u));a.equal(publicAddress('1.1.1.1'),true);a.equal(publicAddress('2001:4860:4860::8888'),true);for(const ip of ['127.0.0.1','10.0.0.1','100.64.0.1','169.254.169.254','192.168.1.5','198.18.0.1','::1','::ffff:127.0.0.1','fc00::1','64:ff9b::a00:1','2001:db8::1','2002:7f00:1::'])a.equal(publicAddress(ip),false,ip);});

test('every built-in provider uses its documented base URL and model-list path',async()=>{
 const expected={
  openai:'https://api.openai.com/v1/models',
  anthropic:'https://api.anthropic.com/v1/models?limit=200',
  gemini:'https://generativelanguage.googleapis.com/v1beta/openai/models',
  openrouter:'https://openrouter.ai/api/v1/models/user?output_modalities=all&limit=200&offset=0',
  groq:'https://api.groq.com/openai/v1/models',
  cerebras:'https://api.cerebras.ai/v1/models',
  deepseek:'https://api.deepseek.com/models',
  huggingface:'https://router.huggingface.co/v1/models',
  mistral:'https://api.mistral.ai/v1/models',
  nvidia:'https://integrate.api.nvidia.com/v1/models',
  'opencode-zen':'https://opencode.ai/zen/v1/models',
  'opencode-go':'https://opencode.ai/zen/go/v1/models'
 };
 const f=fixture(),c=await f.setup();
 const kinds=(await (await f.req('dashboard/state',{cookie:c})).json()).providerKinds.map(k=>k.kind);
 a.deepEqual([...kinds].sort(),Object.keys(expected).sort());
 for(const [kind,url] of Object.entries(expected)){
  f.up.length=0;
  const r=await f.req('dashboard/provider',{cookie:c,body:{action:'save',kind,slug:kind,key:f.key}});
  a.equal(r.status,200,kind);
  const call=f.up.find(u=>u.url.includes('/models'));
  a.ok(call,kind);
  a.equal(call.url,url,kind);
  if(kind==='anthropic')a.equal(call.headers['x-api-key'],f.key,kind);
  else a.equal(call.headers.Authorization,`Bearer ${f.key}`,kind);
 }
 a.equal((await f.req('dashboard/provider',{cookie:c,body:{action:'save',kind:'nope',slug:'nope',key:f.key}})).status,400);
 const view=await (await f.req('dashboard/state',{cookie:c})).json();
 const go=view.providers.find(p=>p.slug==='opencode-go');
 a.equal(go.kind,'opencode-go');a.equal(go.models.length,2);a.ok(!JSON.stringify(view).includes(f.key));
});
test('bare-array and capability-flagged model lists are understood',async()=>{
 const origin2='https://omniroad.example.net';
 const data=new Map();let serial=0;const password='mistral-test-password',email='owner@example.com',setupToken='setup-code-mistral-0123456789';
 const store={async get(k){return structuredClone(data.get(k)||null)},async put(k,value,etag){const cur=data.get(k);if((cur?.etag??null)!==etag)throw Object.assign(new Error('conflict'),{status:409});data.set(k,{etag:String(++serial),value:structuredClone(value)});}};
 const transport=async()=>Response.json([{id:'mistral-large-latest',capabilities:{completion_chat:true}},{id:'mistral-embed',capabilities:{completion_chat:false}}]);
 const run=app({root:randomBytes(32).toString('base64url'),setupToken,origin:origin2,store,transport});
 const req=(path,body,cookie)=>run(new Request(origin2+'/'+path,{method:body===undefined?'GET':'POST',headers:{origin:origin2,...(cookie?{cookie}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)}),path.split('?')[0]);
 const signup=await req('dashboard/setup',{code:setupToken,email,password,consent:true});a.equal(signup.status,200);const cookie=signup.headers.get('set-cookie').split(';')[0];
 const r=await req('dashboard/provider',{action:'save',kind:'mistral',slug:'mistral',key:'fixture_'+randomBytes(18).toString('hex')},cookie);
 a.equal(r.status,200);const v=await r.json();
 a.deepEqual(v.providers[0].models.map(m=>[m.gatewayId,m.chat]),[['mistral/mistral-embed',false],['mistral/mistral-large-latest',true]]);
});

test('creating the owner account requires agreeing to the terms',async()=>{
 const f=fixture();
 const noConsent=await f.req('dashboard/setup',{body:{code:f.setupToken,email:f.email,password:f.password}});
 a.equal(noConsent.status,400);a.match((await noConsent.json()).error.message,/Agree to the Terms/);
 const falsy=await f.req('dashboard/setup',{body:{code:f.setupToken,email:f.email,password:f.password,consent:'yes'}});
 a.equal(falsy.status,400);
 const ok=await f.req('dashboard/setup',{body:{code:f.setupToken,email:f.email,password:f.password,consent:true}});
 a.equal(ok.status,200);
 const owner=[...f.data.values()][0].value.owner;
 a.ok(Date.parse(owner.consentAt)>0,'consent timestamp is stored with the owner');
});

test('Google sign-in accepts only the owner address and never creates an account',async()=>{
 const google={clientId:'client-123.apps.googleusercontent.com',clientSecret:'secret-abc'};
 const f=fixture({google,googleUser:{email:'owner@example.com',email_verified:true}});
 await f.setup();
 const session=await (await f.req('dashboard/session')).json();
 a.equal(session.googleEnabled,true);
 a.equal(JSON.stringify(session).includes('@'),false,'the owner address is not in an unauthenticated session response');
 const start=await f.req('dashboard/auth/google');
 a.equal(start.status,302);
 const location=new URL(start.headers.get('location'));
 a.equal(location.origin,'https://accounts.google.com');
 a.equal(location.searchParams.get('client_id'),google.clientId);
 a.equal(location.searchParams.get('redirect_uri'),origin+'/dashboard/auth/google/callback');
 a.equal(location.searchParams.get('scope'),'openid email');
 const state=location.searchParams.get('state');
 const cookie=start.headers.get('set-cookie');
 a.match(cookie,/^__Host-omniroad-oauth=/);a.match(cookie,/HttpOnly/);a.match(cookie,/SameSite=Lax/);
 const cb=await f.req('dashboard/auth/google/callback?'+new URLSearchParams({state,code:'4/fixture-code'}),{cookie:cookie.split(';')[0]});
 a.equal(cb.status,302);a.equal(cb.headers.get('location'),origin+'/');
 const sc=cb.headers.get('set-cookie');a.match(sc,/^__Host-omniroad=/);
 const authed=await f.req('dashboard/state',{cookie:sc.split(';')[0]});
 a.equal(authed.status,200);a.equal((await authed.json()).account.email,'owner@example.com');
 a.equal(f.up.some(u=>u.url==='https://oauth2.googleapis.com/token'&&String(u.body).includes('grant_type=authorization_code')),true);
});

test('Google sign-in rejects other accounts, unverified addresses and forged callbacks',async()=>{
 const google={clientId:'client-123.apps.googleusercontent.com',clientSecret:'secret-abc'};
 const other=fixture({google,googleUser:{email:'someone.else@gmail.com',email_verified:true}});
 await other.setup();
 const start=await other.req('dashboard/auth/google');
 const state=new URL(start.headers.get('location')).searchParams.get('state');
 const cookie=start.headers.get('set-cookie').split(';')[0];
 const rejected=await other.req('dashboard/auth/google/callback?'+new URLSearchParams({state,code:'4/fixture-code'}),{cookie});
 a.equal(rejected.status,302);a.equal(rejected.headers.get('location'),origin+'/?google=not_owner');
 a.match(rejected.headers.get('set-cookie'),/Max-Age=0/);
 const noSession=await other.req('dashboard/session');
 a.equal((await noSession.json()).signedIn,false);

 const unverified=fixture({google,googleUser:{email:'owner@example.com',email_verified:false}});
 await unverified.setup();
 const s2=await unverified.req('dashboard/auth/google');
 const st2=new URL(s2.headers.get('location')).searchParams.get('state');
 const c2=s2.headers.get('set-cookie').split(';')[0];
 const r2=await unverified.req('dashboard/auth/google/callback?'+new URLSearchParams({state:st2,code:'4/fixture-code'}),{cookie:c2});
 a.equal(r2.headers.get('location'),origin+'/?google=not_owner');

 const forged=fixture({google,googleUser:{email:'owner@example.com',email_verified:true}});
 await forged.setup();
 const s3=await forged.req('dashboard/auth/google');
 const st3=new URL(s3.headers.get('location')).searchParams.get('state');
 const noCookie=await forged.req('dashboard/auth/google/callback?'+new URLSearchParams({state:st3,code:'4/fixture-code'}));
 a.equal(noCookie.status,400);
 const c3=s3.headers.get('set-cookie').split(';')[0];
 const tampered=await forged.req('dashboard/auth/google/callback?'+new URLSearchParams({state:st3.slice(0,-2)+'aa',code:'4/fixture-code'}),{cookie:c3});
 a.equal(tampered.status,400);
 const wrongCode=await forged.req('dashboard/auth/google/callback?'+new URLSearchParams({state:st3,code:'x'}),{cookie:c3});
 a.equal(wrongCode.status,400);
 a.equal((await (await forged.req('dashboard/session')).json()).signedIn,false);
});

test('Google sign-in stays off when it is not configured or when running locally',async()=>{
 const f=fixture();
 a.equal((await f.req('dashboard/auth/google')).status,404);
 const localRun=app({root:randomBytes(32).toString('base64url'),setupToken:'setup-'+randomBytes(12).toString('hex'),origin:'http://127.0.0.1:18765',store:{async get(){return null},async put(){}},transport:async()=>Response.json({}),local:true,google:{clientId:'client-123.apps.googleusercontent.com',clientSecret:'secret-abc'}});
 const info=await (await localRun(new Request('http://127.0.0.1:18765/dashboard/session'),'dashboard/session')).json();
 a.equal(info.local,true);a.equal(info.googleEnabled,false);
});

test('two simultaneous provider saves cannot lose one another',async()=>{
 const f=fixture();const c=await f.setup();
 const key=()=>'fixture_'+randomBytes(18).toString('hex');
 const [a1,a2]=await Promise.all([
  f.req('dashboard/provider',{cookie:c,body:{action:'save',kind:'gemini',slug:'gem',key:key()}}),
  f.req('dashboard/provider',{cookie:c,body:{action:'save',kind:'groq',slug:'groq',key:key()}})
 ]);
 a.deepEqual([a1.status,a2.status].sort(),[200,409],'one save lands, the other is told to reload');
 const stored=()=>[...f.data.values()][0].value.providers.map(p=>p.slug);
 a.equal(stored().length,1,'the landed save is not clobbered');
 const lost=stored()[0]==='gem'?{slug:'groq',kind:'groq'}:{slug:'gem',kind:'gemini'};
 const retry=await f.req('dashboard/provider',{cookie:c,body:{action:'save',slug:lost.slug,kind:lost.kind,key:key()}});
 a.equal(retry.status,200);
 a.deepEqual(stored().sort(),['gem','groq'],'both providers are present after the retry');
});

test('a delete racing a save keeps the state consistent',async()=>{
 const f=fixture();const c=await f.setup();
 const key=()=>'fixture_'+randomBytes(18).toString('hex');
 a.equal((await f.req('dashboard/provider',{cookie:c,body:{action:'save',kind:'gemini',slug:'gem',key:key()}})).status,200);
 const [del,save]=await Promise.all([
  f.req('dashboard/provider',{cookie:c,body:{action:'delete',slug:'gem'}}),
  f.req('dashboard/provider',{cookie:c,body:{action:'save',kind:'groq',slug:'groq',key:key()}})
 ]);
 a.deepEqual([del.status,save.status].sort(),[200,409]);
 const stored=()=>[...f.data.values()][0].value.providers.map(p=>p.slug);
 if(del.status!==200)a.equal((await f.req('dashboard/provider',{cookie:c,body:{action:'delete',slug:'gem'}})).status,200);
 if(save.status!==200)a.equal((await f.req('dashboard/provider',{cookie:c,body:{action:'save',kind:'groq',slug:'groq',key:key()}})).status,200);
 a.deepEqual(stored().sort(),['groq'],'the delete and the save both end up applied');
});

test('the owner address is not exposed to unauthenticated callers',async()=>{
 const google={clientId:'client-123.apps.googleusercontent.com',clientSecret:'secret-abc'};
 const f=fixture({google,googleUser:{email:'owner@example.com',email_verified:true}});
 const before=await f.req('dashboard/session');
 a.equal(before.status,200);
 const body=await before.json();
 a.equal(JSON.stringify(body).includes('@'),false,'no address in any field before setup');
 a.equal(body.needsSetup,true);
 await f.setup();
 const out=await f.req('dashboard/session');
 const text=await out.text();
 a.equal(text.includes('@'),false,'no address in any field after setup either');
 a.match(text,/"signedIn":false/);
 a.match(text,/"googleEnabled":true/);
 a.equal(text.includes('owner@example.com'),false);
 const start=await f.req('dashboard/auth/google');
 a.equal(start.status,302);
 const location=start.headers.get('location');
 a.equal(location.includes('@'),false,'the Google redirect does not carry the owner address');
 a.equal(new URL(location).searchParams.get('login_hint'),null);
 const signedIn=await f.req('dashboard/session',{cookie:(await f.login())});
 const authed=await signedIn.json();
 a.equal(authed.signedIn,true);
 a.equal(authed.email,'owner@example.com','a signed-in owner still gets their own address');
});

test('a pasted key is normalised: quotes and surrounding whitespace are stripped, not rejected',async()=>{
 const f=fixture();const c=await f.setup();
 const bare='fixture_'+randomBytes(18).toString('hex');
 const shapes=[`"${bare}"`,`'${bare}'`,`  ${bare}\n`,`\t"${bare}"\n`];
 for(const pasted of shapes){
  const r=await f.req('dashboard/provider',{cookie:c,body:{action:'save',kind:'gemini',slug:'gem',key:pasted}});
  a.equal(r.status,200,`accepted: ${JSON.stringify(pasted)}`);
  const sent=f.up.at(-1).headers.Authorization;
  a.equal(sent,`Bearer ${bare}`,'the provider receives the key itself, without the paste');
  const state=[...f.data.values()][0].value;
  a.ok(!JSON.stringify(state).includes(bare),'the stored copy stays encrypted');
 }
});

test('a key that is malformed inside is still refused',async()=>{
 const f=fixture();const c=await f.setup();
 const bare='fixture_'+randomBytes(18).toString('hex');
 for(const bad of [bare.slice(0,4)+' '+bare.slice(4),`${bare.slice(0,4)}"${bare.slice(4)}`,'short','""',"''",'   ']){
  const r=await f.req('dashboard/provider',{cookie:c,body:{action:'save',kind:'gemini',slug:'gem',key:bad}});
  a.equal(r.status,400,`refused: ${JSON.stringify(bad)}`);
  a.match((await r.json()).error.message,/Paste the key on its own/);
 }
 a.equal([...f.data.values()][0].value.providers.length,0);
});
