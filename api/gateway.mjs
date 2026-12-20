import {get,put,BlobPreconditionFailedError} from '@vercel/blob';
import {app} from '../lib/core.mjs';
import {blobStore} from '../lib/blob-store.mjs';
const preconditionFailed=e=>e instanceof BlobPreconditionFailedError||/precondition failed|etag mismatch/i.test(e?.message||'');
// The state blob is read on every request, so it must never be served from the
// CDN: a cached copy hands back a weak W/"..." ETag that the write API cannot
// match, which failed every save and delete with a false 409.
const store=blobStore({get,put,isPreconditionError:preconditionFailed});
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
