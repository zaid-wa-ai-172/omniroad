import {get,put,BlobPreconditionFailedError} from '@vercel/blob';
import {app} from '../lib/core.mjs';
const store={
  async get(name){const r=await get(name,{access:'private',useCache:false});if(!r)return null;if(r.statusCode!==200)throw new Error('Store read failed');return {value:await new Response(r.stream).json(),etag:r.blob.etag};},
  async put(name,value,etag,options){try{await put(name,JSON.stringify(value),{access:'private',addRandomSuffix:false,allowOverwrite:!!etag,ifMatch:etag||undefined,contentType:'application/json',cacheControlMaxAge:60,...options});}catch(e){if(e instanceof BlobPreconditionFailedError||(!etag&&/already exists/i.test(e.message)))throw Object.assign(new Error('State changed. Reload and try again.'),{status:409});throw e;}}
};
const locked=()=>Response.json({error:{message:'Omniroad is locked until the owner finishes setup.'}},{status:503,headers:{'Cache-Control':'no-store'}});
let engine;
export default {async fetch(req){
  const u=new URL(req.url);
  const route=u.pathname.startsWith('/v1/')||u.pathname.startsWith('/dashboard/')?u.pathname.slice(1):u.searchParams.get('route')||'';
  try{
    engine??=app({root:process.env.OMNIROAD_ROOT,setupToken:process.env.OMNIROAD_SETUP_TOKEN||null,origin:process.env.OMNIROAD_ORIGIN||(process.env.VERCEL_PROJECT_PRODUCTION_URL?'https://'+process.env.VERCEL_PROJECT_PRODUCTION_URL:''),store});
    return await engine(req,route);
  }catch{return locked();}
}};
