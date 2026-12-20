// Vercel Blob storage for the gateway state, with conditional writes.
//
// The state object is read and rewritten on every dashboard action, so a write
// that loses a concurrent one loses a provider key. Every write is therefore
// conditional on the ETag of the version it was computed from, and a write that
// cannot be proven safe is refused with a 409 instead of being forced through.
const conflict=()=>Object.assign(new Error('State changed. Reload and try again.'),{status:409});

export function blobStore({get,put,isPreconditionError,attempts=3}){
  const read=async name=>{
    const r=await get(name,{access:'private',useCache:false});
    if(!r)return null;
    if(r.statusCode!==200)throw new Error('Store read failed');
    return {value:await new Response(r.stream).json(),etag:r.blob?.etag??null};
  };
  return {
    get:read,
    async put(name,value,etag,options){
      const body=JSON.stringify(value);
      const base={access:'private',addRandomSuffix:false,contentType:'application/json',cacheControlMaxAge:0,...options};
      const write=ifMatch=>put(name,body,{...base,allowOverwrite:!!etag,ifMatch:ifMatch||undefined});
      if(!etag){
        try{await write(null);return;}
        catch(e){if(/already exists/i.test(e?.message||''))throw conflict();throw e;}
      }
      let current=etag;
      for(let attempt=0;attempt<attempts;attempt++){
        try{await write(current);return;}
        catch(e){
          if(!isPreconditionError(e))throw e;
          const fresh=await read(name).catch(()=>null);
          const freshEtag=fresh?.etag??null;
          // The state moved under us: this write is based on a stale version, so
          // the caller must re-read and merge rather than overwrite.
          if(!freshEtag||freshEtag!==current)throw conflict();
          // Same ETag, so the stored state is still the one this write was built
          // from and retrying against it is safe. If it keeps failing the ETag
          // itself is unusable; refusing beats an unconditional overwrite.
        }
      }
      throw conflict();
    }
  };
}
