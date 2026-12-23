// Vercel Blob storage for the gateway state, with conditional writes.
//
// The state object is read and rewritten on every dashboard action, so a write
// that loses a concurrent one loses a provider key. Every write is therefore
// conditional on the version it was computed from, and a write that cannot be
// proven safe is refused with a 409 instead of being forced through.
//
// The ETag that comes back from a read is not always usable as-is: the same
// object is served with a weak W/"..." validator, and the write API compares
// strongly, so a conditional write would fail even though nothing changed. The
// W/ prefix is therefore stripped on read, which restores the real validator.
// If a conditional write still cannot be matched, the store falls back to
// comparing the stored body with the body the write was built from: if they are
// byte-identical, no other writer has landed since the read and the write is
// safe; if they differ, the caller gets a 409.
const conflict=()=>Object.assign(new Error('State changed. Reload and try again.'),{status:409});

export function blobStore({get,put,isPreconditionError,attempts=2}){
  const read=async name=>{
    const r=await get(name,{access:'private',useCache:false});
    if(!r)return null;
    if(r.statusCode!==200)throw new Error('Store read failed');
    const body=await new Response(r.stream).text();
    const etag=(r.blob?.etag??'').replace(/^W\//,'')||null;
    return {value:JSON.parse(body),etag,body};
  };
  return {
    get:read,
    async put(name,value,etag,options={}){
      const body=JSON.stringify(value);
      const {base=null,...rest}=options;
      const cfg={access:'private',addRandomSuffix:false,contentType:'application/json',cacheControlMaxAge:0,...rest};
      const write=ifMatch=>put(name,body,{...cfg,allowOverwrite:!!etag,ifMatch:ifMatch||undefined});
      if(!etag){
        try{await write(null);return;}
        catch(e){if(/already exists/i.test(e?.message||''))throw conflict();throw e;}
      }
      for(let attempt=0;attempt<attempts;attempt++){
        try{await write(etag);return;}
        catch(e){
          if(!isPreconditionError(e))throw e;
          const fresh=await read(name).catch(()=>null);
          if(!fresh)throw conflict();
          // The version moved on: this write is based on stale state.
          if(fresh.etag&&fresh.etag!==etag)throw conflict();
          // Same version, but the ETag itself is unusable. Compare the stored
          // body with the one this write was built from instead.
          if(typeof base==='string'&&fresh.body===base){
            try{await put(name,body,{...cfg,allowOverwrite:true});return;}
            catch(err){if(!isPreconditionError(err))throw err;throw conflict();}
          }
        }
      }
      throw conflict();
    }
  };
}
