import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function identity(pid){const stat=await readFile(`/proc/${pid}/stat`,'utf8');const fields=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/);return {pid,ppid:Number(fields[1]),start:fields[19]};}
async function descendants(root){
 if((await identity(root.pid)).start!==root.start)throw Error('Process identity changed');
 const out=[root],children=await readFile(`/proc/${root.pid}/task/${root.pid}/children`,'utf8');
 for(const id of children.trim().split(/\s+/).filter(Boolean)){try{const child=await identity(Number(id));if(child.ppid===root.pid)out.push(...await descendants(child));}catch{}}
 return out;
}
/** Namespace tables alone cannot identify a process. Join only inodes from verified process descriptors. */
export async function ownedListeners(root){
 if(process.platform!=='linux')throw Error('Socket attribution requires Linux');
 const current=await identity(root.pid);if(current.start!==root.start)throw Error('Process identity changed');
 const processes=await descendants(root),listeners=[];
 for(const process of processes){
  const inodes=new Set();
  for(const fd of await readdir(`/proc/${process.pid}/fd`)){try{const target=await readlink(`/proc/${process.pid}/fd/${fd}`);const m=/^socket:\[(\d+)\]$/.exec(target);if(m)inodes.add(m[1]);}catch(error){if(error.code!=='ENOENT')throw error;}}
  for(const family of ['tcp','tcp6'])for(const row of (await readFile(`/proc/${process.pid}/net/${family}`,'utf8')).trim().split('\n').slice(1)){
   const columns=row.trim().split(/\s+/);if(columns[3]!=='0A'||!inodes.has(columns[9]))continue;
   const [address,port]=columns[1].split(':');listeners.push({pid:process.pid,address,port:parseInt(port,16),family});
  }
  if((await identity(process.pid)).start!==process.start)throw Error('Process identity changed');
 }
 return listeners;
}
export function validateOwnedListeners(sockets,host,port){
 const expected=host==='127.0.0.1'?'0100007F':host==='::1'?'00000000000000000000000001000000':null;
 if(!expected||sockets.some(s=>s.address!==expected))throw Error('Unsafe owned listener');
 return sockets.some(s=>s.address===expected&&s.port===port);
}
export async function launch(input=process.env){
 if(process.platform!=='linux')throw Error('The verified lab launcher requires Linux; no unverified fallback');
 const env={...input};
 const check=checkEnv=>{
  const code=`const {labConfig}=await import(${JSON.stringify(new URL('../../src/modules/whatsapp-lab/config.ts',import.meta.url).href)});labConfig(process.env);`;
  const p=spawnSync(process.execPath,['--experimental-transform-types','--input-type=module','-e',code],{env:checkEnv,stdio:'ignore'});
  if(p.status!==0)throw Error('Invalid lab configuration');
 };
 check({...env,WHATSAPP_LAB_WEBHOOK_SECRET:env.WHATSAPP_LAB_WEBHOOK_SECRET??'0'.repeat(64),WHATSAPP_LAB_CURSOR_SECRET:env.WHATSAPP_LAB_CURSOR_SECRET??'1'.repeat(64)});
 if(env.WHATSAPP_LAB_ENABLED==='true'){env.WHATSAPP_LAB_WEBHOOK_SECRET??=randomBytes(32).toString('hex');env.WHATSAPP_LAB_CURSOR_SECRET??=randomBytes(32).toString('hex');}
 check(env);
 const origin=new URL(env.APP_ORIGIN??'http://127.0.0.1:4319'),host=origin.hostname.replaceAll('[','').replaceAll(']',''),port=Number(origin.port);
 if(!['127.0.0.1','::1'].includes(host)||!port)throw Error('Explicit loopback origin required');
 const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname',host,'--port',String(port)],{env,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',()=>{});child.stderr.on('data',()=>{});
 let root;try{root=await identity(child.pid);}catch{child.kill();throw Error('Cannot attribute server identity');}
 async function stop(){
  let tree=[];try{tree=await descendants(root);}catch{}
  for(const p of tree.reverse())try{if((await identity(p.pid)).start===p.start)process.kill(p.pid,'SIGTERM');}catch{}
  for(let n=0;n<50&&child.exitCode===null;n++)await pause(100);
  for(const p of tree)try{if((await identity(p.pid)).start===p.start)process.kill(p.pid,'SIGKILL');}catch{}
 }
 try{
  for(let n=0;n<150;n++){
   if(child.exitCode!==null)throw Error('Lab server exited before readiness');
   const sockets=await ownedListeners(root);
   if(validateOwnedListeners(sockets,host,port)){
    try{const r=await fetch(origin.origin+'/login',{signal:AbortSignal.timeout(1000)});if(r.ok)return {stop,env,pid:child.pid};}catch{}
   }
   await pause(200);
  }
  throw Error('Lab server readiness deadline exceeded');
 }catch(error){await stop();throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const server=await launch();console.log('Verified loopback lab ready');
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{void server.stop().then(()=>process.exit(0));});
}
