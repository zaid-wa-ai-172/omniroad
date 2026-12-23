import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {blobStore} from '../lib/blob-store.mjs';

class Precondition extends Error{}
const NAME='omniroad/state-v1.json';

// A stand-in for the Vercel Blob client: ETag-conditional writes, the same
// return shapes the store reads, and a switch that makes every conditional
// write fail the way a cached weak ETag did in production.
function fakeBlob({weakReads=false}={}){
  const objects=new Map();let serial=0,broken=false;
  const etag=()=>`"${(++serial).toString(16).padStart(8,'0')}"`;
  return {
    breakConditionalWrites:on=>{broken=on;},
    stored:()=>objects.has(NAME)?JSON.parse(objects.get(NAME).body):null,
    currentEtag:()=>objects.get(NAME)?.etag??null,
    seed(value){objects.set(NAME,{body:JSON.stringify(value),etag:etag()});},
    writes:0,
    async get(name){
      const o=objects.get(name);
      if(!o)return null;
      // A real hot object comes back with a weak validator and no size.
      return {statusCode:200,blob:{etag:weakReads?'W/'+o.etag:o.etag,size:weakReads?0:o.body.length},stream:new Response(o.body).body};
    },
    // A hot object is served with a weak validator the write API will not match.
    weakenEtag(){const o=objects.get(NAME);if(o)o.etag='W/'+o.etag;},
    async put(name,body,options={}){
      this.writes++;
      const o=objects.get(name);
      if(options.ifMatch&&(broken||!o||o.etag!==options.ifMatch))throw new Precondition('Vercel Blob: Precondition failed: ETag mismatch');
      if(!options.allowOverwrite&&o)throw new Error('Vercel Blob: This blob already exists.');
      objects.set(name,{body,etag:etag()});
      return {url:'blob://'+name,etag:objects.get(name).etag};
    }
  };
}
const storeFor=blob=>blobStore({get:(...x)=>blob.get(...x),put:(...x)=>blob.put(...x),isPreconditionError:e=>e instanceof Precondition});
const providers=n=>Array.from({length:n},(_,i)=>({slug:'p'+i,kind:'openai',box:'sealed'}));

test('a stale write cannot overwrite newer state',async()=>{
  const blob=fakeBlob();blob.seed({providers:providers(1)});const store=storeFor(blob);
  const first=await store.get(NAME);
  const stale=await store.get(NAME);
  await store.put(NAME,{providers:providers(2)},first.etag);
  a.deepEqual(blob.stored().providers.map(p=>p.slug),['p0','p1']);
  await a.rejects(()=>store.put(NAME,{providers:providers(3)},stale.etag),e=>e.status===409);
  a.deepEqual(blob.stored().providers.map(p=>p.slug),['p0','p1'],'the newer state survives the stale write');
});

test('two concurrent saves from the same read: one lands, the other is refused, and a retry keeps both',async()=>{
  const blob=fakeBlob();blob.seed({providers:providers(0)});const store=storeFor(blob);
  const base=await store.get(NAME);
  const addA={providers:[{slug:'a',kind:'openai',box:'sealed'}]};
  const addB={providers:[{slug:'b',kind:'groq',box:'sealed'}]};
  const results=await Promise.allSettled([store.put(NAME,addA,base.etag),store.put(NAME,addB,base.etag)]);
  const landed=results.filter(r=>r.status==='fulfilled').length, refused=results.filter(r=>r.status==='rejected');
  a.equal(landed,1,'exactly one concurrent write lands');
  a.equal(refused.length,1);
  a.equal(refused[0].reason.status,409,'the loser is told to reload, not silently dropped');
  const winner=blob.stored().providers.map(p=>p.slug);
  a.equal(winner.length,1);
  // The loser re-reads the winner's version and merges, so nothing is lost.
  const retry=await store.get(NAME);
  const merged={providers:[...retry.value.providers,winner[0]==='a'?{slug:'b',kind:'groq',box:'sealed'}:{slug:'a',kind:'openai',box:'sealed'}]};
  await store.put(NAME,merged,retry.etag);
  a.deepEqual(blob.stored().providers.map(p=>p.slug).sort(),['a','b']);
});

test('a weak ETag that the write API will not match still saves when nothing changed',async()=>{
  const blob=fakeBlob();blob.seed({providers:providers(2)});const store=storeFor(blob);
  const read=await store.get(NAME);
  blob.breakConditionalWrites(true);
  // Without the body it based its write on, the store cannot prove the write is
  // safe, so it refuses rather than overwriting.
  await a.rejects(()=>store.put(NAME,{providers:providers(5)},read.etag),e=>e.status===409);
  a.deepEqual(blob.stored().providers.map(p=>p.slug),['p0','p1'],'the stored state is untouched');
  // With it, and with the stored body unchanged, the write lands.
  await store.put(NAME,{providers:providers(3)},read.etag,{base:read.body});
  a.deepEqual(blob.stored().providers.map(p=>p.slug),['p0','p1','p2']);
});

test('a weak ETag does not let a stale write through: changed content is still a conflict',async()=>{
  const blob=fakeBlob();blob.seed({providers:providers(1)});const store=storeFor(blob);
  const read=await store.get(NAME);
  blob.breakConditionalWrites(true);
  // Someone else's write lands while our ETag is unusable.
  blob.seed({providers:providers(4)});
  await a.rejects(()=>store.put(NAME,{providers:providers(2)},read.etag,{base:read.body}),e=>e.status===409);
  a.deepEqual(blob.stored().providers.map(p=>p.slug),['p0','p1','p2','p3'],'the newer state survives');
});

test('the first write creates the object, and a second create is a conflict',async()=>{
  const blob=fakeBlob();const store=storeFor(blob);
  await store.put(NAME,{providers:providers(1)},null);
  a.equal(blob.stored().providers.length,1);
  await a.rejects(()=>store.put(NAME,{providers:providers(9)},null),e=>e.status===409);
  a.equal(blob.stored().providers.length,1);
});

test('a write against a fresh ETag succeeds after a failed attempt',async()=>{
  const blob=fakeBlob();blob.seed({providers:providers(0)});const store=storeFor(blob);
  const read=await store.get(NAME);
  // Someone else writes between our read and our write.
  await store.put(NAME,{providers:providers(1)},read.etag);
  const fresh=await store.get(NAME);
  await store.put(NAME,{providers:[...fresh.value.providers,{slug:'late',kind:'groq',box:'sealed'}]},fresh.etag);
  a.deepEqual(blob.stored().providers.map(p=>p.slug),['p0','late']);
});

test('a weak validator from a read is normalised, so the conditional path still works',async()=>{
  const blob=fakeBlob({weakReads:true});blob.seed({providers:providers(1)});
  const store=storeFor(blob);
  const read=await store.get(NAME);
  a.match(read.etag,/^"/,'the ETag is handed to the caller in strong form');
  await store.put(NAME,{providers:providers(2)},read.etag,{base:read.body});
  a.deepEqual(blob.stored().providers.map(p=>p.slug),['p0','p1']);
  a.equal(blob.writes,1,'one conditional write, no fallback needed');
});
