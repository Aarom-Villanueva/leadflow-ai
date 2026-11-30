import pg from 'pg';
// LF-033 local purge (D-005bis layer 2, laboratory only): run explicitly by the provisioner. Deletes expired or discarded import batches and,
// by cascade, their staged rows, in bounded chunks. Idempotent: a second run finds nothing. Prints counters only, never row content.
// Scheduling, a service credential and the delayed-purge alert remain a separate production decision (D-005bis); nothing here is scheduled.
const text=process.env.IDENTITY_MIGRATION_URL;
if(!text)throw Error('Explicit local provisioner required');
let url;try{url=new URL(text);}catch{throw Error('Invalid local purge target');}
if(!['postgres:','postgresql:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.search||['/','/postgres','/template0','/template1'].includes(url.pathname))throw Error('Dedicated local database required');
const chunk=200,pool=new pg.Pool({connectionString:text,max:1});
let batches=0,rows=0;
try{
 const c=await pool.connect();
 try{
  const owner=await c.query("select 1 from pg_class where oid='public.import_batches'::regclass and relowner=(select oid from pg_roles where rolname=current_user)");
  if(!owner.rowCount)throw Error('The provisioner that owns import_batches is required');
  for(;;){
   await c.query('begin');
   // SKIP LOCKED: a batch held by a running confirmation is left for the next run instead of waiting on it.
   const doomed=await c.query("select id from import_batches where expires_at<=now() or status='discarded' order by expires_at,id limit $1 for update skip locked",[chunk]);
   if(!doomed.rowCount){await c.query('commit');break;}
   const ids=doomed.rows.map(r=>r.id);
   const counted=await c.query('select count(*)::int n from import_rows where batch_id=any($1::uuid[])',[ids]);
   await c.query('delete from import_batches where id=any($1::uuid[])',[ids]);
   await c.query('commit');
   batches+=ids.length;rows+=counted.rows[0].n;
  }
 }catch(error){await c.query('rollback').catch(()=>{});throw error;}
 finally{c.release();}
}finally{await pool.end();}
console.log(JSON.stringify({purgedBatches:batches,purgedRows:rows}));
