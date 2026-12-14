import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

export async function migrate(env=process.env) {
 const url=new URL(env.IDENTITY_MIGRATION_URL??'invalid:');
 const run=env.WHATSAPP_LAB_RUN_ID;
 const roles={runtime:env.IDENTITY_RUNTIME_ROLE,receiver:env.WHATSAPP_LAB_RECEIVER_ROLE,dispatcher:env.WHATSAPP_LAB_DISPATCH_ROLE,harness:env.WHATSAPP_LAB_HARNESS_ROLE};
 if(!['postgres:','postgresql:'].includes(url.protocol)||!['127.0.0.1','[::1]'].includes(url.hostname)||url.search||url.hash||!/^\/lf037_[a-z0-9_]+_lab$/.test(url.pathname)||!run||Object.values(roles).some(r=>!/^lf037_[a-z0-9_]{1,45}$/.test(r??'')))throw Error('Invalid disposable lab target');
 const pool=new pg.Pool({connectionString:url.toString(),max:1});pool.on('error',()=>{});
 const read=name=>readFileSync(new URL('../../src/shared/database/migrations/'+name,import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const hash=s=>createHash('sha256').update(s).digest('hex');
 const sql=read('0010_whatsapp_lab.sql'),checksum=hash(sql);
 try {
  const c=await pool.connect();
  try {
   // First queries only READ. Never infer safety from the requested connection string alone.
   const target=await c.query('select current_database() db,current_user owner,oid from pg_database where datname=current_database()');
   if(target.rows[0].db!==url.pathname.slice(1)||target.rows[0].owner!==decodeURIComponent(url.username))throw Error('Wrong actual lab database');
   const marker=await c.query('select run_id::text,db_oid,owner_role from public.wa_lab_target');
   if(marker.rows.length!==1||marker.rows[0].run_id!==run||marker.rows[0].db_oid!==target.rows[0].oid||marker.rows[0].owner_role!==target.rows[0].owner)throw Error('Wrong lab marker');
   const previous=await c.query("select sha256 from public.app_migrations where version='0009_ai_assistant'");
   if(previous.rows[0]?.sha256!==hash(read('0009_ai_assistant.sql')))throw Error('Matching prior migration required');
   const old=await c.query("select sha256 from public.app_migrations where version='0010_whatsapp_lab'");
   if(old.rowCount){if(old.rows[0].sha256!==checksum)throw Error('Migration checksum mismatch');return {alreadyApplied:true};}
   const attrs=await c.query('select rolname,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole from pg_roles where rolname=any($1)',[Object.values(roles)]);
   if(attrs.rows.length!==4||attrs.rows.some(r=>r.rolsuper||r.rolbypassrls||r.rolcreatedb||r.rolcreaterole))throw Error('Unprivileged separate roles required');
   if(new Set(Object.values(roles)).size!==4)throw Error('Distinct roles required');
   await c.query('set lock_timeout=5000');
   await c.query(sql.replace(/commit;\s*$/i,''));
   const functions=await c.query("select p.oid::regprocedure::text signature,p.proname from pg_proc p where p.pronamespace='public'::regnamespace and starts_with(p.proname,'lf_wa_')");
   const allow={runtime:['lf_wa_conversations','lf_wa_messages','lf_wa_admit','lf_wa_start','lf_wa_attempt'],receiver:['lf_wa_receive'],dispatcher:['lf_wa_finish_dispatch','lf_wa_mark_unknown']};
   for(const role of Object.values(roles)) {
    await c.query(`grant usage on schema public to "${role}"`);
    const tables=await c.query("select tablename from pg_tables where schemaname='public' and starts_with(tablename,'wa_lab_')");
    for(const t of tables.rows)await c.query(`revoke all on public."${t.tablename}" from "${role}"`);
    for(const f of functions.rows)await c.query(`revoke all on function ${f.signature} from "${role}"`);
   }
   for(const [kind,role] of Object.entries(roles))for(const f of functions.rows)if(kind==='harness'?f.proname.startsWith('lf_wa_lab_'):allow[kind].includes(f.proname))await c.query(`grant execute on function ${f.signature} to "${role}"`);
   await c.query("insert into public.app_migrations(version,sha256) values('0010_whatsapp_lab',$1)",[checksum]);
   const done=await c.query('commit');if(done.command!=='COMMIT')throw Error('Migration not committed');
   return {alreadyApplied:false};
  }catch(error){await c.query('rollback').catch(()=>{});throw error;}finally{c.release();}
 }finally{await pool.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)migrate().then(()=>console.log('Disposable WhatsApp schema verified')).catch(()=>{console.error('WhatsApp lab migration failed; no target details logged');process.exitCode=1;});
