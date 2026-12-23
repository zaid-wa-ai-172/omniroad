'use strict';
const $=id=>document.getElementById(id);
const LOGOS={'openai':'openai.png','anthropic':'anthropic.svg','gemini':'gemini.svg','openrouter':'openrouter.svg','groq':'groq.png','cerebras':'cerebras.png','deepseek':'deepseek.svg','huggingface':'huggingface.svg','mistral':'mistral.svg','nvidia':'nvidia.svg','opencode-zen':'opencode.svg','opencode-go':'opencode.svg','custom':'custom.svg'};
const logoFor=kind=>'/logos/'+(LOGOS[kind]||'custom.svg');
let state, page=0, current=null;
const local=location.protocol==='http:'&&location.hostname==='127.0.0.1';
let setupCode=new URLSearchParams(location.hash.slice(1)).get('setup'), authMode='login';
const googleNote=new URLSearchParams(location.search).get('google');
const GOOGLE_NOTES={not_owner:'That Google account does not own this gateway. Sign in with the dashboard email and password.',rejected:'Google did not confirm the sign-in. Try again, or use your password.',unreachable:'Could not reach Google just now. Try again, or use your password.',cancelled:'Google sign-in was cancelled.'};
if(setupCode)history.replaceState(null,'',location.pathname+location.search);
if(local){$('mode-label').textContent='LOCAL GATEWAY';document.title='Omniroad | Local AI Gateway';}
function setupView(info){
 const setup=!!info?.needsSetup;authMode=setup?'setup':'login';
 const button=$('login-form').querySelector('button[type=submit]'),hint=$('login-hint');
 const google=!!info?.googleEnabled&&!setup;
 $('google-button').hidden=!google;$('google-or').hidden=!google;$('consent-row').hidden=!setup;
 $('login-title').textContent=setup?'Create owner account':'Sign in';
 $('login-copy').textContent=setup?(local?'Choose the email and password for this computer. They are separate from the hosted site.':'Choose the email and password you will use to open this dashboard.'):(local?'Sign in to the dashboard stored on this computer.':"Use the email and password you set for this dashboard.");
 $('pass-label').textContent=setup?'Choose a password (10+ characters)':'Password';
 $('pass').placeholder=setup?'Choose a password':'Your password';
 $('pass').autocomplete=setup?'new-password':'current-password';
 $('pass').minLength=setup?10:0;$('pass').maxLength=256;
 $('login-action').textContent=setup?'Create account':'Sign in';
 $('email').value=info?.email||$('email').value;
 if(setup&&!setupCode){
  hint.hidden=false;hint.textContent=local?'Open the one-time setup link printed in the terminal. Restart Omniroad to get a fresh one.':'Open the one-time setup link from the deployment to create the owner account.';
  button.disabled=true;
 }else{
  hint.hidden=!setup;button.disabled=false;
  hint.textContent=setup?'This setup link works once. After that, sign in with the email and password you choose.':'';
 }
 if(!setup&&googleNote&&GOOGLE_NOTES[googleNote])status('login-message',GOOGLE_NOTES[googleNote],true);
}
const cleanKey=v=>{let k=String(v??'').trim();if(k.length>=2){const q=k[0];if((q==='"'||q==="'")&&k.at(-1)===q)k=k.slice(1,-1).trim();}return k;};
const pageSize=25;
function status(id,text,error=false){const el=$(id);if(!el)return;el.textContent=text;el.toggleAttribute('data-error',error);}
function authView(authed){$('login-view').hidden=authed;$('dashboard-view').hidden=!authed;$('logout').hidden=!authed;if(!authed){state=undefined;clearKey();$('prompt').value='';$('result').textContent='';$('result').hidden=true;$('play-model').value='';$('provider-grid').replaceChildren();$('model-list').replaceChildren();}}
async function api(endpoint,data){
 const r=await fetch('/dashboard/'+endpoint,{method:data===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:data===undefined?{}:{'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
 let body;try{body=await r.json();}catch{throw new Error('Omniroad did not respond. Try again shortly.');}
 if(!r.ok){if(r.status===401&&body.error?.message==='Sign in to Omniroad.')authView(false);throw Object.assign(new Error(body.error?.message||'Request failed.'),{status:r.status});}return body;
}
function el(tag,cl,text){const n=document.createElement(tag);if(cl)n.className=cl;if(text!==undefined)n.textContent=text;return n;}
function btn(text,fn,cls='ghost'){const b=el('button','button '+cls,text);b.type='button';b.addEventListener('click',()=>fn(b));return b;}
async function busy(b,notice,fn){if(b)b.disabled=true;try{await fn();}catch(e){status(notice,e.message,true);}finally{if(b)b.disabled=false;}}
async function copy(value,area,msg){try{await navigator.clipboard.writeText(value);status(area,msg);}catch{status(area,'Clipboard unavailable. Select and copy the value manually.',true);}}
function ask(message){const d=$('confirmation');$('confirm-detail').textContent=message;d.returnValue='cancel';return new Promise(resolve=>{d.addEventListener('close',()=>resolve(d.returnValue==='confirm'),{once:true});d.showModal();});}
function clearKey(){$('new-key').value='';$('generated').hidden=true;}
function kindMeta(kind){return state?.providerKinds?.find(k=>k.kind===kind)||{kind,label:kind,host:'',keyUrl:null,note:null};}
function connLabel(p){return p.kind==='custom'?p.slug:kindMeta(p.kind).label;}
function providerCard(meta,conn,addAnother=false){
 const card=el('article','provider-card'+(conn?' connected':''));
 const head=el('div','provider-head');const img=el('img','provider-logo');img.src=logoFor(meta.kind);img.alt='';img.width=24;img.height=24;img.loading='lazy';
 head.append(img,el('h3','',meta.label));card.append(head);
 const line=el('p','provider-status');
 if(conn){const n=conn.models.length;line.textContent=`${n} model${n===1?'':'s'} available`;line.classList.add('available');}
 else{line.textContent=addAnother?'Add a second endpoint':'No key added';line.classList.add('idle');}
 card.append(line);
 const meta2=el('p','provider-card-meta');
 if(conn){meta2.textContent=[conn.enabled?'chat enabled':'chat disabled',conn.complete?null:'partial catalog'].filter(Boolean).join(' · ');
  if(conn.checkedAt)meta2.append(el('span','card-date',' · '+new Date(conn.checkedAt).toLocaleDateString(undefined,{day:'numeric',month:'short'})));}
 else meta2.textContent=meta.host||'';
 card.append(meta2);
 card.append(btn(conn?'Edit':'Add key',()=>openProvider(meta,conn),conn?'ghost':'primary'));
 return card;
}
function renderProviders(){
 const grid=$('provider-grid');grid.replaceChildren();
 if(!state)return;
 const kinds=state.providerKinds||[];
 const customs=state.providers.filter(p=>p.kind==='custom');
 for(const k of kinds){const conn=state.providers.find(p=>p.kind===k.kind)||null;grid.append(providerCard(k,conn));}
 for(const c of customs)grid.append(providerCard({kind:'custom',label:c.slug,host:c.base},c));
 if(!customs.length||customs.length<3)grid.append(providerCard({kind:'custom',label:'Custom endpoint',host:'Any OpenAI-compatible HTTPS service'},null,customs.length>0));
}
function openProvider(meta,conn){
 current={meta,conn:conn?{slug:conn.slug}:null};
 const custom=meta.kind==='custom';
 $('pd-title').textContent=meta.label;
 const img=$('pd-logo');img.src=logoFor(meta.kind);img.alt='';
 $('pd-host').textContent=conn?(conn.base||meta.host||''):(meta.host||'');
 const note=$('pd-note');note.hidden=!meta.note;note.textContent=meta.note||'';
 $('slug-group').hidden=!custom;$('slug').value=custom?(conn?conn.slug:nextCustomSlug()):'';
 $('slug').required=custom;
 $('custom-group').hidden=!custom;$('custom-base').value=custom?(conn?.base||''):'';$('custom-base').required=custom;
 $('workspace-group').hidden=meta.kind!=='anthropic';$('workspace').value=conn?.workspace||'';
 $('provider-key').value='';
 $('pd-key-label').textContent=conn?'Replace the saved key':'API key';
 $('provider-key').placeholder=conn?'Paste a new key to replace the saved one':'Paste the key from your provider';
 const hint=$('pd-keyhint');hint.replaceChildren();
 if(meta.keyUrl){hint.append(document.createTextNode('Get a key at '));const link=el('a','',meta.keyUrl.replace(/^https?:\/\//,''));link.href=meta.keyUrl;link.target='_blank';link.rel='noopener noreferrer';hint.append(link);}
 $('pd-save').textContent=conn?'Save new key':'Save and test key';
 status('pd-message','');
 const box=$('pd-connected');box.hidden=!conn;
 if(conn){
  $('pd-connected-meta').textContent=`${conn.models.length} models · ${conn.enabled?'chat calls allowed':'chat calls blocked'} · key encrypted and hidden`;
  $('pd-toggle').textContent=conn.enabled?'Disable chat':'Enable chat';
 }
 $('provider-dialog').showModal();
}
function nextCustomSlug(){const taken=new Set(state.providers.map(p=>p.slug));if(!taken.has('custom'))return 'custom';let n=2;while(taken.has('custom-'+n))n++;return 'custom-'+n;}
function currentConn(){const c=current?.conn;return c?state.providers.find(p=>p.slug===c.slug)||null:null;}
function models(){return state.providers.flatMap(p=>p.models.map(m=>({...m,kind:p.kind,slug:p.slug,label:connLabel(p),enabled:p.enabled&&m.chat})));}
function renderModels(){const container=$('model-list');container.replaceChildren();const q=$('filter').value.trim().toLowerCase();const visible=models().filter(m=>!q||(m.gatewayId+' '+m.label).toLowerCase().includes(q));const pages=Math.ceil(visible.length/pageSize);page=Math.min(page,Math.max(0,pages-1));
 if(!visible.length)container.append(el('p','notice',q?'No models match this search.':'Models will appear after you add a provider.'));
 for(const m of visible.slice(page*pageSize,(page+1)*pageSize)){const row=el('div','model-row'),label=el('div','model-label'),buttons=el('div','line');label.append(el('div','model-id',m.gatewayId),el('span','meta'+(m.enabled?' status-enabled':''),`${m.label} · ${m.enabled?'chat enabled':m.chat?'chat disabled':'catalog only'}`));buttons.append(btn('Copy ID',()=>copy(m.gatewayId,'catalog-message','Model ID copied.')));if(m.enabled)buttons.append(btn('Try',()=>{$('play-model').value=m.gatewayId;$('run').disabled=false;$('prompt').focus();}));row.append(label,buttons);container.append(row);}
 $('pagination').hidden=pages<2;$('prev').disabled=page===0;$('next').disabled=page>=pages-1;$('page-label').textContent=`${page+1} / ${pages}`;
 if($('play-model').value&&!models().some(m=>m.enabled&&m.gatewayId===$('play-model').value)){$('play-model').value='';$('run').disabled=true;}}
function render(){$('provider-count').textContent=state.providers.length;$('model-count').textContent=models().length;$('key-status').textContent=state.gateway?'Active':'Not issued';$('base-url').value=state.baseURL;$('rotate').textContent=state.gateway?'Rotate key':'Generate key';$('revoke').hidden=!state.gateway;renderProviders();renderModels();}
async function load(){try{state=await api('state');authView(true);render();}catch(e){authView(false);if(e.status!==401)status('login-message',e.message,true);}}
$('login-form').addEventListener('submit',e=>{e.preventDefault();busy(e.submitter,'login-message',async()=>{const consent=$('consent').checked;
 if(authMode==='setup'&&!consent){status('login-message','Agree to the Terms of Use and the Privacy Policy to create the account.',true);return;}
 status('login-message',authMode==='setup'?'Creating the account…':'Signing in…');const email=$('email').value.trim(),password=$('pass').value;$('pass').value='';
 if(authMode==='setup'){await api('setup',{code:setupCode,email,password,consent:true});setupCode=null;history.replaceState(null,'',location.pathname+location.search);}else await api('login',{email,password});status('login-message','');await load();});});
$('logout').addEventListener('click',async()=>{try{await api('logout',{});authView(false);}catch(e){status('gateway-message',e.message,true);}});
$('pd-cancel').addEventListener('click',()=>{$('provider-dialog').close();current=null;});
$('provider-form').addEventListener('submit',e=>{e.preventDefault();if(!current)return;const meta=current.meta,kind=meta.kind,slug=kind==='custom'?($('slug').value.trim()||'custom'):kind;
 busy($('pd-save'),'pd-message',async()=>{status('pd-message','Contacting the provider…');const key=cleanKey($('provider-key').value);$('provider-key').value='';
  state=await api('provider',{action:'save',kind,slug,key,base:$('custom-base').value.trim(),workspace:$('workspace').value.trim()});
  $('provider-dialog').close();current=null;render();
  status('provider-message',`${meta.label} key saved and its models loaded. Enable chat when you want to call them.`);});});
$('pd-refresh').addEventListener('click',async()=>{const conn=currentConn();if(!conn)return;busy($('pd-refresh'),'pd-message',async()=>{status('pd-message','Refreshing the model list…');state=await api('provider',{action:'refresh',slug:conn.slug});const next=state.providers.find(p=>p.slug===conn.slug);render();if(next)openProvider(kindMeta(next.kind),next);status('pd-message','Model list refreshed. Chat access itself is not tested.');});});
$('pd-toggle').addEventListener('click',async()=>{const conn=currentConn();if(!conn)return;if(!conn.enabled&&!(await ask(`Allow chat calls on ${connLabel(conn)}? Requests may use your credits or bill your provider account.`)))return;
 busy($('pd-toggle'),'pd-message',async()=>{state=await api('provider',{action:'enable',slug:conn.slug,enabled:!conn.enabled});const next=state.providers.find(p=>p.slug===conn.slug);render();if(next)openProvider(kindMeta(next.kind),next);status('pd-message',next?.enabled?'Chat enabled for this connection.':'Chat disabled for this connection.');});});
$('pd-delete').addEventListener('click',async()=>{const conn=currentConn();if(!conn)return;if(!(await ask(`Remove ${connLabel(conn)} and its saved API key?`)))return;
 busy($('pd-delete'),'pd-message',async()=>{state=await api('provider',{action:'delete',slug:conn.slug});$('provider-dialog').close();current=null;render();status('provider-message','Provider removed and its key deleted.');});});
$('copy-base').addEventListener('click',()=>copy(state.baseURL,'gateway-message','Base URL copied.'));
$('copy-example').addEventListener('click',()=>{const id=$('play-model').value||models().find(m=>m.enabled)?.gatewayId||'provider/model-id';const command=`curl '${state.baseURL}/chat/completions' \\\n  -H "Authorization: Bearer $OMNIROAD_API_KEY" \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify({model:id,messages:[{role:'user',content:'Say hello.'}]})}'`;copy(command,'gateway-message','Example copied. Set OMNIROAD_API_KEY before running.');});
for(const act of ['rotate','revoke'])$(act).addEventListener('click',async()=>{if(state.gateway&&!(await ask(act==='rotate'?'Replace the current Omniroad key? The old key will stop working.':'Revoke the current Omniroad key? Connected apps will stop working.')))return;busy($(act),'gateway-message',async()=>{clearKey();const payload=await api('gateway',{action:act});const {newGatewayKey,...next}=payload;state=next;render();if(newGatewayKey){$('new-key').value=newGatewayKey;$('generated').hidden=false;}status('gateway-message',act==='rotate'?'New key created.':'Key revoked.');});});
$('copy-key').addEventListener('click',()=>copy($('new-key').value,'gateway-message','Omniroad API key copied. Keep it private.'));
$('hide-key').addEventListener('click',clearKey);
$('filter').addEventListener('input',()=>{page=0;renderModels();});$('next').addEventListener('click',()=>{page++;renderModels();});$('prev').addEventListener('click',()=>{page--;renderModels();});
$('play-form').addEventListener('submit',e=>{e.preventDefault();const prompt=$('prompt').value.trim();if(!prompt)return;busy(e.submitter,'play-message',async()=>{status('play-message','Waiting for the provider…');$('result').hidden=true;$('result').textContent='';const r=await api('playground',{model:$('play-model').value,prompt});$('result').textContent=r.choices?.[0]?.message?.content||'Provider returned no text.';$('result').hidden=false;status('play-message','Provider responded.');});});
window.addEventListener('pagehide',clearKey);
(async()=>{try{const info=await api('session');if(info.signedIn&&!setupCode){await load();return;}authView(false);setupView({...info,needsSetup:!!setupCode||info.needsSetup});}catch(e){authView(false);status('login-message',e.message,true);}})();
