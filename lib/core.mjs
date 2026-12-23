import {createCipheriv,createDecipheriv,createHash,createHmac,hkdfSync,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {request as httpsRequest} from 'node:https';
import {Readable} from 'node:stream';
import {promisify} from 'node:util';
import ipaddr from 'ipaddr.js';

const PROVIDERS={
  openai:{label:'OpenAI',base:'https://api.openai.com/v1',models:'/models',keyUrl:'https://platform.openai.com/api-keys'},
  anthropic:{label:'Anthropic',base:'https://api.anthropic.com/v1',models:'/models',keyUrl:'https://console.anthropic.com/settings/keys'},
  gemini:{label:'Gemini',base:'https://generativelanguage.googleapis.com/v1beta/openai',models:'/models',keyUrl:'https://aistudio.google.com/apikey'},
  openrouter:{label:'OpenRouter',base:'https://openrouter.ai/api/v1',models:'/models/user?output_modalities=all&limit=200',keyUrl:'https://openrouter.ai/keys'},
  groq:{label:'Groq',base:'https://api.groq.com/openai/v1',models:'/models',keyUrl:'https://console.groq.com/keys'},
  cerebras:{label:'Cerebras',base:'https://api.cerebras.ai/v1',models:'/models',keyUrl:'https://cloud.cerebras.ai/'},
  deepseek:{label:'DeepSeek',base:'https://api.deepseek.com',models:'/models',keyUrl:'https://platform.deepseek.com/api_keys'},
  huggingface:{label:'Hugging Face',base:'https://router.huggingface.co/v1',models:'/models',keyUrl:'https://huggingface.co/settings/tokens'},
  mistral:{label:'Mistral',base:'https://api.mistral.ai/v1',models:'/models',keyUrl:'https://console.mistral.ai/api-keys'},
  nvidia:{label:'NVIDIA NIM',base:'https://integrate.api.nvidia.com/v1',models:'/models',keyUrl:'https://build.nvidia.com/settings'},
  'opencode-zen':{label:'OpenCode Zen',base:'https://opencode.ai/zen/v1',models:'/models',keyUrl:'https://opencode.ai/auth',
    note:'Pay-as-you-go credits at opencode.ai/zen/v1. Some models are only served on Anthropic /messages or OpenAI /responses, so they fail on Chat Completions.'},
  'opencode-go':{label:'OpenCode Go',base:'https://opencode.ai/zen/go/v1',models:'/models',keyUrl:'https://opencode.ai/auth',
    note:'Subscription at opencode.ai/zen/go/v1, same key as Zen. Some models are only served on /messages or /responses, so they fail on Chat Completions.'}
};
const modelsPath=kind=>PROVIDERS[kind]?.models||'/models';
function catalogPath(p,cursor,offset){
  const base=modelsPath(p.kind);
  if(p.kind==='anthropic')return `${base}?limit=200${cursor?'&after_id='+encodeURIComponent(cursor):''}`;
  if(p.kind==='gemini')return `${base}${cursor?'?page_token='+encodeURIComponent(cursor):''}`;
  if(p.kind==='openrouter')return `${base}&offset=${offset}`;
  return base;
}
function chatCapable(m,id){
  if(m.capabilities?.completion_chat===false)return false;
  if(Array.isArray(m.endpoints)&&m.endpoints.length)return m.endpoints.some(x=>typeof x==='string'&&x.endsWith('/chat/completions'));
  if(Array.isArray(m.supported_endpoints)&&m.supported_endpoints.length&&!m.supported_endpoints.some(x=>typeof x==='string'&&x.includes('chat')))return false;
  if(Array.isArray(m.supportedGenerationMethods))return m.supportedGenerationMethods.includes('generateContent');
  if(m.architecture?.output_modalities&&!m.architecture.output_modalities.includes('text'))return false;
  return !/(?:^|[-_/.])(?:embed(?:ding)?s?|whisper|tts|realtime|moderation|dall-e|gpt-image|imagen|veo|sora|rerank|transcri(?:be|ption))(?:[-_/.]|$)/i.test(id);
}
const DAY_LIMIT=25, OUTPUT_LIMIT=2048, INPUT_LIMIT=96*1024, MAX_CATALOG=3500;
const cold=()=>({version:2,owner:null,auth:{failures:0,lockedUntil:0},providers:[],gateway:null});
const scryptAsync=promisify(scrypt);
const SCRYPT={N:32768,r:8,p:1,maxmem:96*1024*1024};
const SESSION_MS=12*60*60*1000, MAX_FAILURES=5, LOCK_BASE_MS=30*1000, LOCK_MAX_MS=15*60*1000;
const normEmail=e=>typeof e==='string'?e.trim().toLowerCase():'';
const emailOk=e=>typeof e==='string'&&e.length<=254&&/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(e);
const passwordOk=pw=>typeof pw==='string'&&pw.length>=10&&pw.length<=256;
const derivePassword=async(password,salt)=>await scryptAsync(password,salt,64,SCRYPT);
const sameBuffer=(a,b)=>Buffer.isBuffer(a)&&Buffer.isBuffer(b)&&a.length===b.length&&timingSafeEqual(a,b);
const normalizeState=s=>{const v=s&&typeof s==='object'?s:{};
  return {version:2,owner:v.owner&&typeof v.owner==='object'?v.owner:null,
    auth:{failures:Number.isInteger(v.auth?.failures)?v.auth.failures:0,lockedUntil:Number.isFinite(v.auth?.lockedUntil)?v.auth.lockedUntil:0},
    providers:Array.isArray(v.providers)?v.providers:[],gateway:v.gateway&&typeof v.gateway==='object'?v.gateway:null};};
const hash=s=>createHash('sha256').update(s).digest('hex');
const base64=b=>Buffer.from(b).toString('base64url');
const unbase64=s=>Buffer.from(s,'base64url');
const safe=(a,b)=>typeof a==='string'&&typeof b==='string'&&timingSafeEqual(Buffer.from(hash(a),'hex'),Buffer.from(hash(b),'hex'));
const fail=(status,message)=>Object.assign(new Error(message),{status});
const json=(data,status=200,headers={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const err=(status,message)=>json({error:{message,type:status>=500?'server_error':'invalid_request_error',code:status}},status);
const guard=(ok,s,m)=>{if(!ok) throw fail(s,m)};
const idOk=id=>typeof id==='string'&&/^[a-zA-Z0-9_.:/@+-]{1,250}$/.test(id);
const keyOk=k=>typeof k==='string'&&/^[a-zA-Z0-9_./+=~:-]{8,2048}$/.test(k);
// A key pasted from a provider dashboard often arrives with a trailing newline
// or wrapped in the quotes of whatever it was copied out of. Those are part of
// the paste, not the key, so they are stripped before the key is checked.
const cleanKey=input=>{
  if(typeof input!=='string')return '';
  let k=input.trim();
  if(k.length>=2){const q=k[0];if((q==='"'||q==="'")&&k.at(-1)===q)k=k.slice(1,-1).trim();}
  return k;
};

export function customBase(input){
  let u; try{u=new URL(input)}catch{throw fail(400,'Enter the provider’s HTTPS base URL.')}
  guard(typeof input==='string'&&input.length<260&&/^https:\/\//i.test(input)&&u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&!u.search&&!u.hash,400,'Use HTTPS on port 443 with no login, query, or fragment.');
  const host=u.hostname.toLowerCase();
  guard(!ipaddr.isValid(host)&&/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)&&!/(?:^|\.)(?:localhost|local|internal|lan|home|invalid|test|example|onion|arpa|alt)$/.test(host),400,'Use a public DNS hostname, not an IP or private hostname.');
  guard(/^\/[A-Za-z0-9/_~.-]*$/.test(u.pathname)&&!u.pathname.includes('//'),400,'Use an ordinary API base path, such as /v1.');
  return `${u.origin}${u.pathname.replace(/\/$/,'')}`;
}
export const publicAddress=address=>{
  try{const a=ipaddr.parse(address);return a.range()==='unicast'&&(a.kind()==='ipv4'||a.match(ipaddr.parse('2000::'),3))}catch{return false}
};

async function httpsPinned(url, options){
  const u=new URL(url);
  const records=await Promise.race([lookup(u.hostname,{all:true,verbatim:true}),new Promise((_,reject)=>{setTimeout(()=>reject(new Error('DNS timeout')),5000).unref()})]);
  if(!records.length||records.some(x=>!publicAddress(x.address)))throw fail(400,'Custom hostname must resolve only to public addresses.');
  const chosen=records.find(x=>x.family===4)||records[0];
  return new Promise((resolve,reject)=>{
    const rq=httpsRequest(u,{method:options.method,headers:options.headers,signal:options.signal,
      lookup:(_h,o,cb)=>o.all?cb(null,[chosen]):cb(null,chosen.address,chosen.family),family:chosen.family,agent:false,rejectUnauthorized:true},res=>{
      const h=new Headers();for(const [k,v] of Object.entries(res.headers)) if(v!==undefined)h.set(k,Array.isArray(v)?v.join(', '):v);
      const status=res.statusCode??502, noBody=[204,205,304].includes(status);
      if(noBody)res.resume();
      resolve(new Response(noBody?null:Readable.toWeb(res),{status,headers:h}));
    });
    rq.on('error',reject);rq.end(options.body);
  });
}
async function readText(stream,limit){
  if(!stream)return '';
  const reader=stream.getReader();const chunks=[];let n=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;n+=value.byteLength;if(n>limit){reader.cancel().catch(()=>{});throw new Error('body limit')}chunks.push(Buffer.from(value));}return Buffer.concat(chunks,n).toString('utf8');}
  finally{reader.releaseLock()}
}
async function readJson(req){
  guard(/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')||''),415,'Use application/json.');
  try{const obj=JSON.parse(await readText(req.body,INPUT_LIMIT));guard(obj&&typeof obj==='object'&&!Array.isArray(obj),400,'Send a JSON object.');return obj;}
  catch{throw fail(400,'Send a JSON object under 96 KB.');}
}
function upstreamError(status){
  switch(status){
    case 401:case 403: return fail(status,'Provider rejected the key or access to this model. Check the provider key and permissions.');
    case 402:return fail(402,'Provider requires billing or credits for this request.');
    case 404:return fail(404,'Provider could not find this model or endpoint. Refresh the provider catalog.');
    case 400:case 422:return fail(400,'Provider rejected the model or request format. Try a compatible chat model.');
    case 429:return fail(429,'Provider rate or quota limit reached.');
    default:return fail(502,'Provider did not return a usable response.');
  }
}
async function upstream(p,key,path,{body,chat=false,signal}={},transport){
  const headers={'Accept':chat&&body?.stream?'text/event-stream':'application/json','Accept-Encoding':'identity'};
  if(p.kind==='anthropic'&&!chat){headers['x-api-key']=key;headers['anthropic-version']='2023-06-01';}
  else headers.Authorization=`Bearer ${key}`;
  if(body)headers['Content-Type']='application/json';
  if(p.workspace)headers['anthropic-workspace-id']=p.workspace;
  const timeout=AbortSignal.timeout(chat?75000:12000);
  const opts={method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,redirect:'manual',signal:signal?AbortSignal.any([signal,timeout]):timeout};
  let r;
  try{r=await (transport||(p.kind==='custom'?httpsPinned:fetch))(p.base+path,opts);}catch(e){if(e.status)throw e;throw fail(opts.signal.aborted?504:502,'Provider could not be reached.');}
  if(!r.ok){r.body?.cancel().catch(()=>{});throw upstreamError(r.status);}
  return r;
}
const clean=(s,key)=>s.split(key).join('[redacted]');
async function catalog(p,key,transport){
  const seen=new Map();let cursor='';let complete=true;let offset=0;
  for(let page=0;page<12;page++){
    const path=catalogPath(p,cursor,offset);
    const r=await upstream(p,key,path,{},transport);let j;
    try{j=JSON.parse(clean(await readText(r.body,4*1024*1024),key));}catch{throw fail(502,'Provider returned an invalid or oversized catalog.');}
    const list=Array.isArray(j)?j:j.data||j.models;guard(Array.isArray(list),502,'Provider did not return a model list.');
    for(const m of list){
      if(!m||typeof m!=='object')continue;
      let id=m.id??m.name;if(p.kind==='gemini'&&typeof id==='string')id=id.replace(/^models\//,'');
      if(!idOk(id)||seen.has(id))continue;
      const nonchat=!chatCapable(m,id);
      if(seen.size>=MAX_CATALOG){complete=false;break;}
      seen.set(id,{id,chat:!nonchat});
    }
    if(!complete)break;
    if(p.kind==='openrouter'){
      offset+=list.length; const more=Number.isInteger(j.total_count)?offset<j.total_count:list.length===200;
      if(!more)break; if(!list.length||page===11){complete=false;break;} continue;
    }
    const next=p.kind==='anthropic'&&j.has_more?j.last_id:p.kind==='gemini'?j.nextPageToken??j.next_page_token:undefined;
    if(!next)break;
    if(typeof next!=='string'||next.length>1200||next===cursor||page===11){complete=false;break;}
    cursor=next;
  }
  return {items:[...seen.values()].sort((a,b)=>a.id.localeCompare(b.id)),complete};
}
function sse(body,key,model){
  const reader=body.getReader();const decoder=new TextDecoder();const encoder=new TextEncoder();let pending='',total=0,done=false;
  function event(line){
    if(!line.startsWith('data:'))return '';
    const text=line.slice(5).trim();
    if(text==='[DONE]'){done=true;return 'data: [DONE]\n\n';}
    try{const raw=JSON.parse(clean(text,key));if(raw.error)return 'data: {"error":{"message":"Provider stopped the stream."}}\n\n';if(raw&&typeof raw==='object'&&Array.isArray(raw.choices)){raw.model=model;return 'data: '+JSON.stringify(raw)+'\n\n';}}catch{}
    return '';
  }
  return new ReadableStream({
    async pull(controller){
      try{let out='';while(!out&&!done){const chunk=await reader.read();if(chunk.done){pending+=decoder.decode();if(pending)out+=event(pending);if(!done){out+='data: {"error":{"message":"Provider stream ended early."}}\n\n';done=true;}break;}
        total+=chunk.value.byteLength;if(total>4*1024*1024)throw new Error('limit');pending+=decoder.decode(chunk.value,{stream:true});
        for(let i;(i=pending.indexOf('\n'))!==-1;){out+=event(pending.slice(0,i));pending=pending.slice(i+1);if(done)break;}
      }if(out)controller.enqueue(encoder.encode(out));if(done){reader.cancel().catch(()=>{});controller.close();}}
      catch{controller.enqueue(encoder.encode('data: {"error":{"message":"Provider stream interrupted."}}\n\n'));reader.cancel().catch(()=>{});controller.close();}
    },cancel(){return reader.cancel();}
  });
}

export function app({root,origin,store,transport,local=false,setupToken=null,google=null,now=()=>Date.now()}){
  guard(typeof root==='string'&&/^[A-Za-z0-9_-]{43}$/.test(root)&&Buffer.from(root,'base64url').length===32&&typeof origin==='string'&&!!origin,503,'Omniroad is not configured yet.');
  const cookieName=local?'omniroad-local-session':'__Host-omniroad';
  const cookie=(v,maxAge)=>`${cookieName}=${v}; ${local?'':'Secure; '}HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
  const seed=Buffer.from(root,'base64url');
  const derive=info=>Buffer.from(hkdfSync('sha256',seed,Buffer.alloc(0),info,32));
  const boxKey=derive('OmniRoad provider credential encryption v1');
  const sessionKey=derive('OmniRoad dashboard session v1');
  const sig=data=>createHmac('sha256',sessionKey).update(data).digest('base64url');
  const binding=p=>Buffer.from(JSON.stringify([p.slug,p.kind,p.base,p.workspace??null]));
  function seal(text,p){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',boxKey,iv);c.setAAD(binding(p));const ct=Buffer.concat([c.update(text,'utf8'),c.final()]);return [iv,c.getAuthTag(),ct].map(x=>x.toString('base64url')).join('.');}
  function unseal(p){const [iv,tag,ct]=p.box.split('.').map(x=>Buffer.from(x,'base64url'));const d=createDecipheriv('aes-256-gcm',boxKey,iv);d.setAAD(binding(p));d.setAuthTag(tag);return Buffer.concat([d.update(ct),d.final()]).toString('utf8');}
  const state=async()=>{const row=await store.get('omniroad/state-v1.json');return row?{etag:row.etag,body:row.body??null,value:normalizeState(row.value)}:{value:cold(),etag:null,body:null};};
  const writeState=(previous)=>store.put('omniroad/state-v1.json',previous.value,previous.etag,{base:previous.body});
  const modelId=(p,m)=>`${p.slug}/${m.id}`;
  const sigFor=(owner,data)=>createHmac('sha256',sessionKey).update(`${owner.createdAt}|${Number(owner.epoch)||0}|${data}`).digest('base64url');
  const signedIn=async req=>{const val=(req.headers.get('cookie')??'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';
    const match=/^(\d{10,15})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(val);if(!match)return false;
    const [,expiry,nonce,signature]=match;if(+expiry<=now())return false;
    const {value:s}=await state();if(!s.owner)return false;
    return safe(signature,sigFor(s.owner,`${expiry}.${nonce}`));};
  const sessionResponse=(owner,body)=>{const data=`${now()+SESSION_MS}.${randomBytes(16).toString('base64url')}`;
    return json(body,200,{'Set-Cookie':cookie(data+'.'+sigFor(owner,data),Math.floor(SESSION_MS/1000))});};
  const lockRemaining=s=>Math.max(0,(Number(s.auth?.lockedUntil)||0)-now());
  const googleOn=()=>!!(google&&typeof google.clientId==='string'&&google.clientId&&typeof google.clientSecret==='string'&&google.clientSecret);
  const oauthCookieName=local?'omniroad-oauth':'__Host-omniroad-oauth';
  const oauthCookie=(v,maxAge)=>`${oauthCookieName}=${v}; ${local?'':'Secure; '}HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
  const redirect=(location,extra={})=>new Response(null,{status:302,headers:{Location:location,'Cache-Control':'no-store',...extra}});
  const backTo=reason=>redirect(`${origin}/?google=${encodeURIComponent(reason)}`,{'Set-Cookie':oauthCookie('',0)});
  const gfetch=transport||fetch;
  function view(s){return {origin,baseURL:origin+'/v1',account:s.owner?{email:s.owner.email}:null,gateway:s.gateway?{issuedAt:s.gateway.issuedAt}:null,providerKinds:Object.entries(PROVIDERS).map(([kind,m])=>({kind,label:m.label,host:new URL(m.base).host,keyUrl:m.keyUrl||null,note:m.note||null})),providers:s.providers.map(({slug,kind,base,workspace,enabled,items,checkedAt,complete})=>({slug,kind,base:kind==='custom'?base:undefined,workspace,enabled,checkedAt,complete,models:items.map(m=>({...m,gatewayId:modelId({slug},m)}))})),limits:{daily:local?null:DAY_LIMIT,output:local?null:OUTPUT_LIMIT}};}
  async function takeSlot(){const day=new Date(now()).toISOString().slice(0,10);const path=`omniroad/quota/${day}.json`;
    for(let i=0;i<4;i++){const q=await store.get(path);const count=q?.value?.count??0;guard(Number.isInteger(count)&&count>=0,503,'Usage meter is not ready.');guard(count<DAY_LIMIT,429,`Omniroad daily limit reached (${DAY_LIMIT} requests, resets midnight UTC).`);
      try{await store.put(path,{count:count+1},q?.etag??null,{ttlDays:7});return;}catch(e){if(e.status!==409)throw e;}}
    throw fail(429,'Omniroad is busy. Try again shortly.');
  }
  async function completion(req,input,s){
    const {model,messages,stream=false}=input;
    guard(typeof model==='string'&&model.length<300&&Array.isArray(messages)&&messages.length>0&&messages.length<=100&&typeof stream==='boolean',400,'Provide a model ID, messages, and optional boolean stream.');
    let p,m;for(const provider of s.providers){m=provider.items.find(row=>modelId(provider,row)===model);if(m){p=provider;break;}}
    guard(p&&m,404,'Model not found. Copy its Omniroad ID from the dashboard.');
    guard(p.enabled,403,'The owner has not enabled chat calls for this provider.');
    guard(m.chat,400,'This catalog model does not support Chat Completions.');
    guard(messages.every(v=>v&&['system','developer','user','assistant','tool'].includes(v.role)&&(typeof v.content==='string'||v.content===null||Array.isArray(v.content))),400,'Use Chat Completions message roles and content.');
    if(p.kind==='custom')guard(messages.every(v=>typeof v.content==='string'),400,'Custom endpoints use text-only messages in Omniroad.');
    for(const v of messages)if(Array.isArray(v.content))guard(v.content.every(part=>part?.type==='text'&&typeof part.text==='string'),400,'Omniroad v1 supports text-only content parts.');
    const max=input.max_completion_tokens??input.max_tokens??(local?undefined:512);
    guard(max===undefined||(Number.isSafeInteger(max)&&max>0&&(local||max<=OUTPUT_LIMIT)),400,local?'Use a positive output token limit.':`Use a positive output limit up to ${OUTPUT_LIMIT} tokens.`);
    const body={model:m.id,messages:messages.map(({role,content,name,tool_calls,tool_call_id})=>({role,content,name,tool_calls,tool_call_id})),stream};
    if(max!==undefined||p.kind==='anthropic')body[p.kind==='openai'?'max_completion_tokens':'max_tokens']=max??4096;
    for(const f of ['temperature','top_p','stop','response_format','tool_choice','reasoning_effort','stream_options']) if(input[f]!==undefined)body[f]=input[f];
    if(input.tools!==undefined){guard(Array.isArray(input.tools)&&input.tools.every(t=>t?.type==='function'),400,'Only client-defined function tools are supported. Omniroad never runs them.');body.tools=input.tools;}
    const key=unseal(p); if(!local)await takeSlot();
    const r=await upstream(p,key,'/chat/completions',{body,chat:true,signal:req.signal},transport);
    if(stream){guard(r.body&&r.headers.get('content-type')?.toLowerCase().includes('text/event-stream'),502,'Provider did not return a chat stream.');return new Response(sse(r.body,key,model),{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform','X-Content-Type-Options':'nosniff'}});}
    let data;try{data=JSON.parse(clean(await readText(r.body,4*1024*1024),key));}catch{throw fail(502,'Provider returned an invalid chat response.');}
    guard(Array.isArray(data?.choices),502,'Provider returned no chat choices.'); data.model=model;return json(data);
  }
  return async function handler(req,route){
    try{
      if(route.startsWith('dashboard/')){
        if(req.method==='POST')guard(req.headers.get('origin')===origin,403,'Open the dashboard directly to make changes.');
        if(route==='dashboard/session'&&req.method==='GET'){
          const {value:s}=await state();const authed=await signedIn(req);
          // The owner's address is private: this endpoint answers unauthenticated callers,
          // so it says only whether a session exists, never who the owner is.
          return json({local,needsSetup:!s.owner,signedIn:authed,email:authed&&s.owner?s.owner.email:null,lockedFor:lockRemaining(s),googleEnabled:googleOn()&&!local});
        }
        if(route==='dashboard/setup'&&req.method==='POST'){
          guard(typeof setupToken==='string'&&setupToken.length>=16,503,'Owner setup is not available on this deployment. Set the setup code and redeploy.');
          const v=await readJson(req);
          guard(typeof v.code==='string'&&v.code.length<=200&&safe(v.code,setupToken),403,'That setup link is not valid.');
          const previous=await state();const s=previous.value;
          if(s.owner&&s.owner.tokenHash&&safe(hash(v.code),s.owner.tokenHash))throw fail(403,'This setup link has already been used. Change the setup code to reset the owner account.');
          const email=normEmail(v.email);guard(emailOk(email),400,'Enter a valid email address.');
          guard(passwordOk(v.password),400,'Choose a password with at least 10 characters.');
          guard(v.consent===true,400,'Agree to the Terms and the Privacy Policy to create the account.');
          const salt=randomBytes(16);
          s.owner={email,salt:base64(salt),hash:base64(await derivePassword(v.password,salt)),createdAt:new Date(now()).toISOString(),epoch:0,consentAt:new Date(now()).toISOString(),tokenHash:hash(v.code)};
          s.auth={failures:0,lockedUntil:0};
          await writeState(previous);
          return sessionResponse(s.owner,{ok:true,email});
        }
        if(route==='dashboard/login'&&req.method==='POST'){
          const previous=await state();const s=previous.value;
          guard(s.owner,409,'No owner account yet. Open the setup link to create one.');
          const wait=lockRemaining(s);guard(!wait,429,`Too many failed attempts. Try again in ${Math.ceil(wait/1000)} seconds.`);
          const v=await readJson(req);
          const email=normEmail(v.email);
          const stored=Buffer.from(s.owner.hash,'base64url');
          const attempt=emailOk(email)&&passwordOk(v.password)?await derivePassword(v.password,Buffer.from(s.owner.salt,'base64url')):null;
          if(!attempt||email!==s.owner.email||!sameBuffer(attempt,stored)){
            if(attempt)attempt.fill(0);
            const failures=(Number(s.auth?.failures)||0)+1;
            s.auth=failures>=MAX_FAILURES?{failures:0,lockedUntil:now()+Math.min(LOCK_MAX_MS,LOCK_BASE_MS*2**(failures-MAX_FAILURES))}:{failures,lockedUntil:0};
            await writeState(previous);
            throw fail(401,'Email or password not accepted.');
          }
          attempt.fill(0);
          if(s.auth?.failures||s.auth?.lockedUntil){s.auth={failures:0,lockedUntil:0};await writeState(previous);}
          return sessionResponse(s.owner,{ok:true,email:s.owner.email});
        }
        if(route==='dashboard/auth/google'&&req.method==='GET'){
          guard(googleOn(),404,'Google sign-in is not configured on this deployment.');
          const {value:s}=await state();guard(s.owner,409,'Create the owner account first.');
          const nonce=randomBytes(16).toString('base64url'),stamp=now()+10*60_000;
          const stateParam=`${stamp}.${nonce}.${sig(`${stamp}.${nonce}`)}`;
          const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
          u.searchParams.set('client_id',google.clientId);
          u.searchParams.set('redirect_uri',origin+'/dashboard/auth/google/callback');
          u.searchParams.set('response_type','code');
          u.searchParams.set('scope','openid email');
          u.searchParams.set('state',stateParam);
          u.searchParams.set('prompt','select_account');
          return redirect(u.toString(),{'Set-Cookie':oauthCookie(stateParam,600)});
        }
        if(route==='dashboard/auth/google/callback'&&req.method==='GET'){
          guard(googleOn(),404,'Google sign-in is not configured on this deployment.');
          const url=new URL(req.url);
          if(url.searchParams.get('error'))return backTo('cancelled');
          const stateParam=url.searchParams.get('state')||'',code=url.searchParams.get('code')||'';
          const [stamp,nonce,signature]=stateParam.split('.');
          const sent=(req.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(oauthCookieName+'='))?.slice(oauthCookieName.length+1)||'';
          guard(stamp&&nonce&&signature&&+stamp>now()&&safe(signature,sig(`${stamp}.${nonce}`))&&safe(stateParam,sent),400,'This Google sign-in expired. Start again.');
          guard(/^[\w./-]{10,400}$/.test(code),400,'Google did not return a sign-in code.');
          const form=new URLSearchParams({code,client_id:google.clientId,client_secret:google.clientSecret,redirect_uri:origin+'/dashboard/auth/google/callback',grant_type:'authorization_code'});
          let tokens;
          try{tokens=await gfetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:form.toString()});}
          catch{return backTo('unreachable');}
          if(!tokens.ok)return backTo('rejected');
          let access;
          try{access=(await tokens.json()).access_token;}catch{return backTo('rejected');}
          guard(typeof access==='string'&&access.length<4096,502,'Google did not return an access token.');
          let me;
          try{const r=await gfetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+access,Accept:'application/json'}});if(!r.ok)return backTo('rejected');me=await r.json();}
          catch{return backTo('unreachable');}
          const previous=await state();const s=previous.value;
          guard(s.owner,409,'Create the owner account first.');
          if(me?.email_verified!==true||normEmail(me?.email)!==s.owner.email)return backTo('not_owner');
          const data=`${now()+SESSION_MS}.${randomBytes(16).toString('base64url')}`;
          return redirect(origin+'/',{'Set-Cookie':cookie(data+'.'+sigFor(s.owner,data),Math.floor(SESSION_MS/1000))});
        }
        guard(await signedIn(req),401,'Sign in to Omniroad.');
        const previous=await state(); const s=previous.value;
        if(route==='dashboard/logout'&&req.method==='POST'){
          if(s.owner){s.owner.epoch=(Number(s.owner.epoch)||0)+1;await writeState(previous);}
          return json({ok:true},200,{'Set-Cookie':cookie('',0)});
        }
        if(route==='dashboard/state'&&req.method==='GET')return json(view(s));
        guard(req.method==='POST',405,'Use POST for this path.');
        const v=await readJson(req);
        if(route==='dashboard/gateway'){
          guard(v.action==='rotate'||v.action==='revoke',400,'Choose rotate or revoke.');
          const value=v.action==='rotate'?'omniroad_'+randomBytes(32).toString('base64url'):null;
          s.gateway=value?{hash:hash(value),issuedAt:new Date(now()).toISOString()}:null;
          await writeState(previous);return json({...view(s),newGatewayKey:value});
        }
        if(route==='dashboard/playground')return completion(req,{model:v.model, messages:[{role:'user',content:v.prompt}], stream:false,max_tokens:300},s).catch(e=>err(e.status||503,e.status?e.message:'Omniroad temporarily unavailable.'));
        if(route==='dashboard/provider'){
          const {action,slug}=v;guard(typeof slug==='string'&&/^[a-z][a-z0-9-]{1,22}$/.test(slug),400,'Use a 2–23 character provider label with letters, digits, or hyphens.');
          const idx=s.providers.findIndex(p=>p.slug===slug); const old=s.providers[idx];
          if(action==='delete'){guard(old,404,'Provider not found.');s.providers.splice(idx,1);}
          else if(action==='enable'){guard(old&&typeof v.enabled==='boolean',400,'Choose an existing provider and enable or disable.');old.enabled=v.enabled;}
          else if(action==='refresh'){guard(old,404,'Provider not found.');const fresh=await catalog(old,unseal(old),transport);Object.assign(old,{items:fresh.items,complete:fresh.complete,checkedAt:new Date(now()).toISOString()});}
          else if(action==='save'){
            guard(old||s.providers.length<20,400,'Omniroad supports up to 20 provider connections.');
            const kind=v.kind;guard(typeof kind==='string'&&(kind==='custom'||Object.hasOwn(PROVIDERS,kind)),400,'Choose a supported provider.');
            const p={slug,kind,base:kind==='custom'?customBase(v.base):PROVIDERS[kind].base,enabled:false};
            if(kind==='anthropic'&&v.workspace){guard(typeof v.workspace==='string'&&/^wrkspc_[A-Za-z0-9_-]{5,100}$/.test(v.workspace),400,'Enter a valid Anthropic workspace ID or leave blank.');p.workspace=v.workspace;}
            const key=cleanKey(v.key);
            guard(keyOk(key),400,'That does not look like an API key. Paste the key on its own, with no quotes, spaces or line breaks.');
            const fresh=await catalog(p,key,transport);
            guard(fresh.items.length>0,400,'No models were listed. Check the key and base URL.');
            p.box=seal(key,p);p.items=fresh.items;p.complete=fresh.complete;p.checkedAt=new Date(now()).toISOString();
            if(old)s.providers[idx]=p;else s.providers.push(p);
          }else throw fail(400,'Unknown provider action.');
          await writeState(previous);return json(view(s));
        }
        throw fail(404,'Route not found.');
      }
      if(route==='v1/models'||route==='v1/chat/completions'){
        const tok=/^Bearer (omniroad_[A-Za-z0-9_-]{43})$/i.exec(req.headers.get('authorization')||'')?.[1];
        guard(tok,401,'Use an Omniroad key as Bearer authorization.');
        const {value:s}=await state();guard(s.gateway&&safe(hash(tok),s.gateway.hash),401,'Omniroad key invalid or revoked.');
        if(route==='v1/models'&&req.method==='GET')return json({object:'list',data:s.providers.flatMap(p=>p.items.map(m=>({id:modelId(p,m),object:'model',created:0,owned_by:p.kind,chat_supported:m.chat,chat_enabled:p.enabled&&m.chat})))});
        if(route==='v1/chat/completions'&&req.method==='POST')return await completion(req,await readJson(req),s);
        throw fail(405,'Method not allowed.');
      }
      return err(404,'Route not found.');
    }catch(e){return err(e.status||503,e.status?e.message:'Omniroad temporarily unavailable.');}
  };
}
