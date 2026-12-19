import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {randomBytes} from 'node:crypto';
import {app,customBase,publicAddress} from '../lib/core.mjs';

const origin='https://omniroad.example.net';
const day='2026-12-20T00:00:00Z';
function fixture(){
 const data=new Map(),up=[],passphrase=randomBytes(30).toString('base64url');let serial=0;
 const store={async get(k){return structuredClone(data.get(k)||null)},async put(k,value,etag){const current=data.get(k);if((current?.etag??null)!==etag)throw Object.assign(new Error('conflict'),{status:409});data.set(k,{etag:String(++serial),value:structuredClone(value)});}};
 const transport=async(url,init)=>{up.push({url,...init});if(url.includes('/models'))return Response.json({data:[{id:'models/test-chat'},{id:'test-embedding'}]});const params=JSON.parse(init.body);if(params.stream){const text='data: '+JSON.stringify({model:params.model,choices:[{delta:{content:'hello'}}]})+'\n\ndata: [DONE]\n\n';return new Response(new ReadableStream({start(c){c.enqueue(Buffer.from(text.slice(0,21)));c.enqueue(Buffer.from(text.slice(21)));c.close();}}),{headers:{'content-type':'text/event-stream'}});}return Response.json({model:params.model,choices:[{message:{content:'hello'}}]});};
 const run=app({root:randomBytes(32).toString('base64url'),passphrase,origin,store,transport,now:()=>Date.parse(day)});
 const req=(path,{auth,body,cookie,csrf=origin}={})=>run(new Request(`${origin}/${path}`,{method:body===undefined?'GET':'POST',headers:{'origin':csrf,...(auth?{authorization:`Bearer ${auth}`} :{}),...(cookie?{'cookie':cookie}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)}),path);
 const login=async()=>{const r=await req('dashboard/login',{body:{passphrase}});a.equal(r.status,200);a.match(r.headers.get('set-cookie'),/Secure; HttpOnly; SameSite=Strict/);return r.headers.get('set-cookie').split(';')[0];};
 const key='fixture_'+randomBytes(18).toString('hex');
 const connect=async(cookie)=>{const r=await req('dashboard/provider',{cookie,body:{action:'save',kind:'gemini',slug:'gem',key}});a.equal(r.status,200);const j=await r.json();a.equal(j.providers[0].models.length,2);a.ok(!JSON.stringify(j).includes(key));return j;};
 const token=async(cookie)=>{const r=await req('dashboard/gateway',{cookie,body:{action:'rotate'}});a.equal(r.status,200);return (await r.json()).newGatewayKey;};
 return {up,data,passphrase,req,login,connect,token,key};
}
test('owner and API access are separate; dashboard writes require same-origin',async()=>{const f=fixture();a.equal((await f.req('dashboard/state')).status,401);a.equal((await f.req('dashboard/login',{body:{passphrase:'wrong'}})).status,401);a.equal((await f.req('dashboard/login',{body:{passphrase:f.passphrase},csrf:'https://different.example.net'})).status,403);const c=await f.login();a.equal((await f.req('v1/models',{cookie:c})).status,401);const t=await f.token(c);a.equal((await f.req('dashboard/state',{auth:t})).status,401);a.equal((await f.req('dashboard/state',{cookie:c+'q'})).status,401);});
test('provider catalogue, encrypted state, namespaced model IDs, quota, streaming, rotate, revoke',async()=>{const f=fixture(),c=await f.login();await f.connect(c);let t=await f.token(c);const s=[...f.data.values()][0].value;a.notEqual(s.providers[0].box,f.key);a.ok(!JSON.stringify(s).includes(f.key));a.ok(!JSON.stringify(s).includes(t));const models=(await (await f.req('v1/models',{auth:t})).json()).data;a.deepEqual(models.map(m=>[m.id,m.chat_supported,m.chat_enabled]),[['gem/test-chat',true,false],['gem/test-embedding',false,false]]);const body={model:'gem/test-chat',messages:[{role:'user',content:'hi'}]};a.equal((await f.req('v1/chat/completions',{auth:t,body})).status,403);a.equal((await f.req('dashboard/provider',{cookie:c,body:{action:'enable',slug:'gem',enabled:true}})).status,200);const chat=await f.req('v1/chat/completions',{auth:t,body});a.equal(chat.status,200);a.equal((await chat.json()).model,'gem/test-chat');a.equal(JSON.parse(f.up.at(-1).body).model,'test-chat');a.equal(f.up.at(-1).headers.Authorization,`Bearer ${f.key}`);const streamed=await f.req('v1/chat/completions',{auth:t,body:{...body,stream:true}});a.match(streamed.headers.get('content-type'),/event-stream/);a.match(await streamed.text(),/gem\/test-chat[\s\S]*\[DONE\]/);a.equal((await f.req('v1/chat/completions',{auth:t,body:{...body,max_tokens:4096}})).status,400);for(let i=0;i<23;i++)a.equal((await f.req('v1/chat/completions',{auth:t,body})).status,200);a.equal((await f.req('v1/chat/completions',{auth:t,body})).status,429);const old=t;t=await f.token(c);a.equal((await f.req('v1/models',{auth:old})).status,401);a.equal((await f.req('v1/models',{auth:t})).status,200);a.equal((await f.req('dashboard/gateway',{cookie:c,body:{action:'revoke'}})).status,200);a.equal((await f.req('v1/models',{auth:t})).status,401);});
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
 const f=fixture(),c=await f.login();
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
 const data=new Map();let serial=0;const passphrase=randomBytes(30).toString('base64url');
 const store={async get(k){return structuredClone(data.get(k)||null)},async put(k,value,etag){const cur=data.get(k);if((cur?.etag??null)!==etag)throw Object.assign(new Error('conflict'),{status:409});data.set(k,{etag:String(++serial),value:structuredClone(value)});}};
 const transport=async()=>Response.json([{id:'mistral-large-latest',capabilities:{completion_chat:true}},{id:'mistral-embed',capabilities:{completion_chat:false}}]);
 const run=app({root:randomBytes(32).toString('base64url'),passphrase,origin:origin2,store,transport});
 const req=(path,body,cookie)=>run(new Request(origin2+'/'+path,{method:body===undefined?'GET':'POST',headers:{origin:origin2,...(cookie?{cookie}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)}),path);
 const login=await req('dashboard/login',{passphrase});const cookie=login.headers.get('set-cookie').split(';')[0];
 const r=await req('dashboard/provider',{action:'save',kind:'mistral',slug:'mistral',key:'fixture_'+randomBytes(18).toString('hex')},cookie);
 a.equal(r.status,200);const v=await r.json();
 a.deepEqual(v.providers[0].models.map(m=>[m.gatewayId,m.chat]),[['mistral/mistral-embed',false],['mistral/mistral-large-latest',true]]);
});
