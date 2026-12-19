import {get,put,BlobPreconditionFailedError} from '@vercel/blob';
import {app} from '../lib/core.mjs';
const conflict=()=>Object.assign(new Error('State changed. Reload and try again.'),{status:409});
const preconditionFailed=e=>e instanceof BlobPreconditionFailedError||/precondition failed|etag mismatch/i.test(e?.message||'');
// The state blob is read on every request, so it must never be served from the
// CDN: a cached copy hands back a weak W/"..." ETag that the write API cannot
// match, which failed every save and delete with a false 409.
const store={
  async get(name){
    const r=await get(name,{access:'private',useCache:false});
    if(!r)return null;
    if(r.statusCode!==200)throw new Error('Store read failed');
    return {value:await new Response(r.stream).json(),etag:r.blob.etag};
  },
  async put(name,value,etag,options){
    const body=JSON.stringify(value);
    const base={access:'private',addRandomSuffix:false,contentType:'application/json',cacheControlMaxAge:0,...options};
    const write=ifMatch=>put(name,body,{...base,allowOverwrite:!!etag,ifMatch:ifMatch||undefined});
    try{await write(etag);}
    catch(e){
      if(!etag){if(/already exists/i.test(e.message||''))throw conflict();throw e;}
      if(!preconditionFailed(e))throw e;
      // Re-read once: if the state really moved, report the conflict. If the ETag
      // is unchanged it is simply unusable, so write rather than deadlock.
      const fresh=await get(name,{access:'private',useCache:false}).catch(()=>null);
      const freshEtag=fresh?.blob?.etag??null;
      if(freshEtag&&freshEtag!==etag)throw conflict();
      await write(null);
    }
  }
};
const locked=()=>Response.json({error:{message:'Omniroad is locked until the owner finishes setup.'}},{status:503,headers:{'Cache-Control':'no-store'}});
let engine;
export default {async fetch(req){
  const u=new URL(req.url);
  const route=u.pathname.startsWith('/v1/')||u.pathname.startsWith('/dashboard/')?u.pathname.slice(1):u.searchParams.get('route')||'';
  try{
    engine??=app({root:process.env.OMNIROAD_ROOT,setupToken:process.env.OMNIROAD_SETUP_TOKEN||null,origin:process.env.OMNIROAD_ORIGIN||(process.env.VERCEL_PROJECT_PRODUCTION_URL?'https://'+process.env.VERCEL_PROJECT_PRODUCTION_URL:''),store,google:{clientId:process.env.GOOGLE_CLIENT_ID||'',clientSecret:process.env.GOOGLE_CLIENT_SECRET||''}});
    return await engine(req,route);
  }catch{return locked();}
}};
