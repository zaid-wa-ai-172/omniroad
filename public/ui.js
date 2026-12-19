'use strict';
const $=id=>document.getElementById(id);
const names={openai:'OpenAI',gemini:'Gemini',anthropic:'Anthropic',openrouter:'OpenRouter',groq:'Groq',custom:'Custom'};
let state, edit=null, page=0;
const local=location.protocol==='http:'&&location.hostname==='127.0.0.1';
let localConfig=null, setupCode=local?new URLSearchParams(location.hash.slice(1)).get('setup'):null;
if(setupCode)history.replaceState(null,'',location.pathname+location.search);
if(local){$('mode-label').textContent='LOCAL GATEWAY';document.title='Omniroad | Local AI Gateway';}
function setupView(){const needed=!!localConfig?.needsSetup;
 $('login-title').textContent=needed?'Set up local Omniroad':'Unlock Omniroad';
 $('login-copy').textContent=needed?'Choose a new passphrase to encrypt your local profile. It is separate from the hosted site.':local?'Unlock the profile stored on this computer. The hosted site is not used.':'Your dashboard and API key controls are private.';
 $('pass-label').textContent=needed?'Choose a local passphrase (14+ characters)':'Dashboard passphrase';
 $('pass').placeholder=needed?'Choose a new passphrase':'Enter passphrase';$('pass').autocomplete=needed?'new-password':'current-password';$('pass').minLength=needed?14:0;$('pass').maxLength=256;
 $('login-action').textContent=needed?'Create local profile':'Unlock dashboard';$('login-form').querySelector('button').disabled=needed&&!setupCode;
 if(needed&&!setupCode)status('login-message','Open the one-time setup link printed in the terminal. Restart Omniroad to get a fresh link.',true);
}
const pageSize=25;
function status(id,text,error=false){const el=$(id);el.textContent=text;el.toggleAttribute('data-error',error);}
function authView(authed){$('login-view').hidden=authed;$('dashboard-view').hidden=!authed;$('logout').hidden=!authed;if(!authed){state=undefined;clearKey();resetForm();$('prompt').value='';$('result').textContent='';$('result').hidden=true;$('play-model').value='';$('provider-list').replaceChildren();$('model-list').replaceChildren();}}
async function api(endpoint,data){
 const r=await fetch('/dashboard/'+endpoint,{method:data===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:data===undefined?{}:{'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
 let body;try{body=await r.json();}catch{throw new Error('Omniroad did not respond. Try again shortly.');}
 if(!r.ok){if(r.status===401&&body.error?.message==='Sign in to Omniroad.')authView(false);throw Object.assign(new Error(body.error?.message||'Request failed.'),{status:r.status});}return body;
}
function el(tag,cl,text){const n=document.createElement(tag);if(cl)n.className=cl;if(text!==undefined)n.textContent=text;return n;}
function btn(text,fn,cls='ghost'){const b=el('button','button '+cls,text);b.type='button';b.addEventListener('click',()=>fn(b));return b;}
async function busy(b,notice,fn){b.disabled=true;try{await fn();}catch(e){status(notice,e.message,true);}finally{b.disabled=false;}}
async function copy(value,area,msg){try{await navigator.clipboard.writeText(value);status(area,msg);}catch{status(area,'Clipboard unavailable. Select and copy the value manually.',true);}}
function ask(message){const d=$('confirmation');$('confirm-detail').textContent=message;d.returnValue='cancel';return new Promise(resolve=>{d.addEventListener('close',()=>resolve(d.returnValue==='confirm'),{once:true});d.showModal();});}
function clearKey(){$('new-key').value='';$('generated').hidden=true;}
function fields(){const kind=$('kind').value;$('custom-group').hidden=kind!=='custom';$('custom-base').required=kind==='custom';$('workspace-group').hidden=kind!=='anthropic';$('slug').placeholder=kind==='custom'?'your-provider':kind;}
function resetForm(){edit=null;$('provider-form').reset();$('slug').readOnly=false;$('provider-form-title').textContent='Add a provider';$('cancel-edit').hidden=true;fields();}
function editing(p){edit=p.slug;$('kind').value=p.kind;$('slug').value=p.slug;$('slug').readOnly=true;$('custom-base').value=p.base||'';$('workspace').value=p.workspace||'';$('provider-key').value='';$('provider-form-title').textContent='Replace key or settings for '+p.slug;$('cancel-edit').hidden=false;fields();$('provider-key').focus();}
function renderProviders(){const box=$('provider-list');box.replaceChildren();if(!state.providers.length){box.append(el('p','notice','No providers yet. Add one below to discover its models.'));return;}
 for(const p of state.providers){const row=el('div','provider-row'),label=el('div','model-label'),line=el('div','line');label.append(el('strong','',p.slug+' · '+names[p.kind]),el('span','meta',`${p.models.length} listed · ${p.enabled?'chat enabled':'chat disabled'}${p.complete?'':' · partial catalog'}`));
 if(p.checkedAt)label.append(el('span','meta','Catalog refreshed '+new Date(p.checkedAt).toLocaleString()));
 const act=(title,action,more={},q='')=>btn(title,async(b)=>{if(q&&!(await ask(q)))return;busy(b,'provider-message',async()=>{status('provider-message','Working…');state=await api('provider',{action,slug:p.slug,...more});render();status('provider-message',action==='refresh'?'Key accepted for model discovery. Individual chat access not tested.':action==='delete'?'Provider removed.':'Chat setting saved.');});});
 line.append(act('Test / refresh','refresh'),btn('Edit',()=>editing(p)),act(p.enabled?'Disable chat':'Enable chat','enable',{enabled:!p.enabled},p.enabled?'':'Allow chat calls on this provider? Requests may use your credits or bill your provider account.'),act('Delete','delete',{},`Remove ${p.slug} and its saved API key?`));row.append(label,line);box.append(row);}}
function models(){return state.providers.flatMap(p=>p.models.map(m=>({...m,kind:p.kind,slug:p.slug,enabled:p.enabled&&m.chat})));}
function renderModels(){const container=$('model-list');container.replaceChildren();const q=$('filter').value.trim().toLowerCase();const visible=models().filter(m=>!q||(m.gatewayId+' '+names[m.kind]).toLowerCase().includes(q));const pages=Math.ceil(visible.length/pageSize);page=Math.min(page,Math.max(0,pages-1));
 if(!visible.length)container.append(el('p','notice',q?'No models match this search.':'Models will appear after you add a provider.'));
 for(const m of visible.slice(page*pageSize,(page+1)*pageSize)){const row=el('div','model-row'),label=el('div','model-label'),buttons=el('div','line');label.append(el('div','model-id',m.gatewayId),el('span','meta'+(m.enabled?' status-enabled':''),`${names[m.kind]} · ${m.enabled?'chat enabled':m.chat?'chat disabled':'catalog only'}`));buttons.append(btn('Copy ID',()=>copy(m.gatewayId,'catalog-message','Model ID copied.')));if(m.enabled)buttons.append(btn('Try',()=>{$('play-model').value=m.gatewayId;$('run').disabled=false;$('prompt').focus();}));row.append(label,buttons);container.append(row);}
 $('pagination').hidden=pages<2;$('prev').disabled=page===0;$('next').disabled=page>=pages-1;$('page-label').textContent=`${page+1} / ${pages}`;
 if($('play-model').value&&!models().some(m=>m.enabled&&m.gatewayId===$('play-model').value)){$('play-model').value='';$('run').disabled=true;}}
function render(){$('provider-count').textContent=state.providers.length;$('model-count').textContent=models().length;$('key-status').textContent=state.gateway?'Active':'Not issued';$('base-url').value=state.baseURL;$('rotate').textContent=state.gateway?'Rotate key':'Generate key';$('revoke').hidden=!state.gateway;renderProviders();renderModels();}
async function load(){try{state=await api('state');authView(true);render();}catch(e){authView(false);if(e.status!==401)status('login-message',e.message,true);}}
$('login-form').addEventListener('submit',e=>{e.preventDefault();busy(e.submitter,'login-message',async()=>{status('login-message','Unlocking…');const passphrase=$('pass').value;$('pass').value='';if(localConfig?.needsSetup){await api('setup',{passphrase,code:setupCode});setupCode=null;localConfig.needsSetup=false;setupView();}else await api('login',{passphrase});status('login-message','');await load();});});
$('logout').addEventListener('click',async()=>{try{await api('logout',{});authView(false);}catch(e){status('gateway-message',e.message,true);}});
$('kind').addEventListener('change',fields);$('cancel-edit').addEventListener('click',resetForm);
$('provider-form').addEventListener('submit',e=>{e.preventDefault();const kind=$('kind').value,slug=(edit||$('slug').value).trim();busy(e.submitter,'provider-message',async()=>{status('provider-message','Contacting provider…');const key=$('provider-key').value.trim();$('provider-key').value='';state=await api('provider',{action:'save',kind,slug,key,base:$('custom-base').value.trim(),workspace:$('workspace').value.trim()});resetForm();render();status('provider-message','Key saved and catalog loaded. Enable chat if you want to use these models.');});});
$('copy-base').addEventListener('click',()=>copy(state.baseURL,'gateway-message','Base URL copied.'));
$('copy-example').addEventListener('click',()=>{const id=$('play-model').value||models().find(m=>m.enabled)?.gatewayId||'provider/model-id';const command=`curl '${state.baseURL}/chat/completions' \\\n  -H \"Authorization: Bearer $OMNIROAD_API_KEY\" \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify({model:id,messages:[{role:'user',content:'Say hello.'}]})}'`;copy(command,'gateway-message','Example copied. Set OMNIROAD_API_KEY before running.');});
for(const act of ['rotate','revoke'])$(act).addEventListener('click',async()=>{if(state.gateway&&!(await ask(act==='rotate'?'Replace the current Omniroad key? The old key will stop working.':'Revoke the current Omniroad key? Connected apps will stop working.')))return;busy($(act),'gateway-message',async()=>{clearKey();const payload=await api('gateway',{action:act});const {newGatewayKey,...next}=payload;state=next;render();if(newGatewayKey){$('new-key').value=newGatewayKey;$('generated').hidden=false;}status('gateway-message',act==='rotate'?'New key created.':'Key revoked.');});});
$('copy-key').addEventListener('click',()=>copy($('new-key').value,'gateway-message','Omniroad API key copied. Keep it private.'));
$('hide-key').addEventListener('click',clearKey);
$('filter').addEventListener('input',()=>{page=0;renderModels();});$('next').addEventListener('click',()=>{page++;renderModels();});$('prev').addEventListener('click',()=>{page--;renderModels();});
$('play-form').addEventListener('submit',e=>{e.preventDefault();const prompt=$('prompt').value.trim();if(!prompt)return;busy(e.submitter,'play-message',async()=>{status('play-message','Waiting for the provider…');$('result').hidden=true;$('result').textContent='';const r=await api('playground',{model:$('play-model').value,prompt});$('result').textContent=r.choices?.[0]?.message?.content||'Provider returned no text.';$('result').hidden=false;status('play-message','Provider responded.');});});
window.addEventListener('pagehide',clearKey);
(async()=>{if(local){try{localConfig=await api('local-mode');setupView();}catch(e){authView(false);status('login-message',e.message,true);return;}}await load();})();
