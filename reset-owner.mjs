// Removes the owner account from the local profile so a new email and password
// can be created. Provider connections, their encrypted keys and the Omniroad
// gateway key are kept.
import {readFile,rename,unlink,open,chmod} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';

const dir=process.env.OMNIROAD_DIR||join(homedir(),'.omniroad');
const file=join(dir,'state.json');
let raw;
try{raw=await readFile(file,'utf8');}catch(e){
  console.error(e.code==='ENOENT'?`No local profile found at ${file}. Start Omniroad once first.`:`Could not read ${file}: ${e.message}`);
  process.exit(1);
}
let row;
try{row=JSON.parse(raw);}catch{console.error(`${file} is not valid JSON. Nothing was changed.`);process.exit(1);}
const value=row?.value;
if(!value||typeof value!=='object'){console.error(`${file} does not hold an Omniroad profile. Nothing was changed.`);process.exit(1);}
if(!value.owner){console.log('There is no owner account to reset. Run npm start and open the setup link it prints.');process.exit(0);}
const providers=Array.isArray(value.providers)?value.providers.length:0;
value.owner=null;
value.auth={failures:0,lockedUntil:0};
const temp=file+'.'+randomBytes(9).toString('hex')+'.tmp';
const handle=await open(temp,'wx',0o600);
try{await handle.writeFile(JSON.stringify({etag:randomBytes(16).toString('hex'),value}),'utf8');await handle.sync();}finally{await handle.close();}
await rename(temp,file);
await chmod(file,0o600).catch(()=>{});
console.log(`Owner account removed. ${providers} provider connection${providers===1?'':'s'} and the Omniroad gateway key were kept.`);
console.log('Run npm start again and open the fresh one-time setup link to create a new email and password.');
