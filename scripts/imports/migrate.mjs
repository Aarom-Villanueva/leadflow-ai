import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import pg from 'pg';
// LF-033: applies 0008_lead_imports after a matching 0007, atomically with its ledger row and the runtime grants. Local destinations only.
const role=process.env.IDENTITY_RUNTIME_ROLE,text=process.env.IDENTITY_MIGRATION_URL;
if(!text||!role||!/^[a-z_][a-z0-9_]{0,62}$/.test(role))throw Error('Explicit local provisioner and runtime required');
let url;try{url=new URL(text);}catch{throw Error('Invalid local migration target');}
if(!['postgres:','postgresql:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.search||['/','/postgres','/template0','/template1'].includes(url.pathname))throw Error('Dedicated local database required');
const read=name=>readFileSync(new URL('../../src/shared/database/migrations/'+name,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const hash=value=>createHash('sha256').update(value).digest('hex');
const sql=read('0008_lead_imports.sql'),checksum=hash(sql),pool=new pg.Pool({connectionString:text,max:1});
try{
 const c=await pool.connect();
 try{
  // Bounded waits: adding columns and triggers needs short exclusive locks on the identity tables; a running application must not stall it forever.
  await c.query('set lock_timeout=5000');
  await c.query('select pg_advisory_lock(260033)');
  const owned=await c.query("select count(*)::int n from pg_class where relnamespace='public'::regnamespace and relname in('user','session','account','verification','app_migrations') and relowner=(select oid from pg_roles where rolname=current_user)");
  if(owned.rows[0].n!==5)throw Error('Original provisioner and prior schema required');
  const roles=await c.query("select rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or pg_has_role(rolname,current_user,'MEMBER') as unsafe from pg_roles where rolname=$1",[role]);
  if(roles.rows.length!==1||roles.rows[0].unsafe)throw Error('Separate unprivileged runtime required');
  const prior=await c.query("select sha256 from app_migrations where version='0007_password_recovery'");
  if(prior.rows[0]?.sha256!==hash(read('0007_password_recovery.sql')))throw Error('Matching 0007 required');
  const old=await c.query("select sha256 from app_migrations where version='0008_lead_imports'");
  if(old.rowCount){if(old.rows[0].sha256!==checksum)throw Error('Migration checksum mismatch');console.log('Lead import migration already applied with matching checksum');}
  else{
   const existing=await c.query("select to_regclass('public.import_batches') b,to_regclass('public.import_rows') r,exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname like 'lf_import_%') f");
   if(existing.rows[0].b||existing.rows[0].r||existing.rows[0].f)throw Error('Unknown lead import schema; refusing overwrite');
   if(!/commit;\s*$/i.test(sql))throw Error('Transactional migration required');
   // Private staging: the runtime may read, stage and update through RLS, never delete (the provisioner purges). Grants commit with the schema.
   await c.query(sql.replace(/commit;\s*$/i,()=>`grant select,insert,update on import_batches,import_rows to "${role}";grant execute on function lf_import_discard(uuid,uuid) to "${role}";insert into app_migrations(version,sha256) values('0008_lead_imports','${checksum}');commit;`));
   console.log('Lead import schema and grants applied atomically');
  }
 }catch(error){
  if(error&&error.code==='55P03')throw Error('Lock wait exceeded 5000 ms and nothing was changed. Drain the application and run this migration again.');
  throw error;
 }finally{try{await c.query('rollback');await c.query('select pg_advisory_unlock(260033)');}finally{c.release();}}
}finally{await pool.end();}
