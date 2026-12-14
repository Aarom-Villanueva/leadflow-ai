import { randomUUID, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { migrate } from './migrate.mjs';

export async function createLab(adminUrl) {
 const url=new URL(adminUrl??'invalid:');
 if(!['postgres:','postgresql:'].includes(url.protocol)||!['127.0.0.1','[::1]'].includes(url.hostname)||url.search||url.hash||url.pathname!=='/postgres')throw Error('Explicit loopback maintenance connection required');
 const run=randomUUID(),tag=run.replaceAll('-','').slice(0,12),database=`lf037_${tag}_lab`;
 const roles={owner:`lf037_${tag}_owner`,runtime:`lf037_${tag}_runtime`,receiver:`lf037_${tag}_receiver`,dispatcher:`lf037_${tag}_dispatcher`,harness:`lf037_${tag}_harness`};
 const setup=new pg.Pool({connectionString:adminUrl,max:1});setup.on('error',()=>{});
 const connections=Object.fromEntries(Object.entries(roles).map(([k,role])=>{const u=new URL(url);u.pathname='/'+database;u.username=role;u.password='';return [k,u.toString()];}));
 let created=false;const createdRoles=[];let dbOid;
 const env={IDENTITY_MIGRATION_URL:connections.owner,IDENTITY_RUNTIME_ROLE:roles.runtime,WHATSAPP_LAB_RECEIVER_ROLE:roles.receiver,WHATSAPP_LAB_DISPATCH_ROLE:roles.dispatcher,WHATSAPP_LAB_HARNESS_ROLE:roles.harness,WHATSAPP_LAB_RUN_ID:run};
 async function drop(){
  if(created){const actual=await setup.query('select oid,datdba from pg_database where datname=$1',[database]);
   if(actual.rowCount){if(actual.rows[0].oid!==dbOid)throw Error('Refusing a replaced database');await setup.query(`drop database "${database}" with(force)`);}created=false;}
  for(const role of [...createdRoles].reverse())await setup.query(`drop role "${role}"`);
  createdRoles.length=0;await setup.end();
 }
 try {
  if((await setup.query('select 1 from pg_database where datname=$1',[database])).rowCount||(await setup.query('select 1 from pg_roles where rolname=any($1)',[Object.values(roles)])).rowCount)throw Error('Refusing existing resources');
  for(const role of Object.values(roles)){await setup.query(`create role "${role}" login noinherit nosuperuser nocreatedb nocreaterole nobypassrls`);createdRoles.push(role);}
  await setup.query(`create database "${database}" owner "${roles.owner}"`);created=true;dbOid=(await setup.query('select oid from pg_database where datname=$1',[database])).rows[0].oid;
  for(const name of ['identity','leads','activity','analytics','organizations','invitations','recovery','imports','ai']){
   const result=spawnSync(process.execPath,[`scripts/${name}/migrate.mjs`],{env:{...process.env,...env},encoding:'utf8'});
   if(result.status!==0)throw Error('Prior lab migration failed: '+name+' '+result.stderr.slice(0,500));
  }
  const owner=new pg.Pool({connectionString:connections.owner,max:1});
  try{await owner.query('create table wa_lab_target(run_id uuid not null,db_oid oid not null,owner_role text not null);revoke all on wa_lab_target from public');await owner.query('insert into wa_lab_target values($1,$2,$3)',[run,dbOid,roles.owner]);}finally{await owner.end();}
  await migrate(env);
  return {run,database,roles,connections,env:{...env,DATABASE_URL:connections.runtime,APP_ORIGIN:'http://127.0.0.1:4319',AUTH_SECRET:randomBytes(32).toString('hex'),WHATSAPP_LAB_ENABLED:'true',LEADFLOW_RUNTIME_MODE:'local-lab',WHATSAPP_LAB_RECEIVER_DATABASE_URL:connections.receiver,WHATSAPP_LAB_DISPATCH_DATABASE_URL:connections.dispatcher,WHATSAPP_LAB_WEBHOOK_SECRET:randomBytes(32).toString('hex'),WHATSAPP_LAB_CURSOR_SECRET:randomBytes(32).toString('hex')},drop};
 }catch(error){await drop();throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const lab=await createLab(process.env.WHATSAPP_LAB_ADMIN_URL);console.log('Disposable schema and four roles created and checked');await lab.drop();console.log('Disposable database and roles removed');}
