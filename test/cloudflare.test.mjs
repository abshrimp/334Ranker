import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../worker/index.mjs';
import {claim,deliver} from '../src/delivery.mjs';
import {compactReport,csvFor} from '../src/live-ranking.mjs';
const schema=readFileSync(new URL('../worker/migrations/0001_initial.sql',import.meta.url),'utf8');
const compactSchema=readFileSync(new URL('../worker/migrations/0002_compact_rankings.sql',import.meta.url),'utf8');
const errorSchema=readFileSync(new URL('../worker/migrations/0003_error_claims.sql',import.meta.url),'utf8');
const observationSchema=readFileSync(new URL('../worker/migrations/0004_observation_claims.sql',import.meta.url),'utf8');
const winnerSchema=readFileSync(new URL('../worker/migrations/0005_winner_claims.sql',import.meta.url),'utf8');
const flyingSchema=readFileSync(new URL('../worker/migrations/0006_flying_posts.sql',import.meta.url),'utf8');
const day='2026-12-06';
function fixture(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON;'+schema+compactSchema+errorSchema+observationSchema+winnerSchema+flyingSchema);
 let failBatch=false,failR2=false;
 const DB={prepare(query){return {query,params:[],bind(...params){return {...this,params}},async first(){return sql.prepare(query).get(...this.params)??null},async run(){return {meta:sql.prepare(query).run(...this.params)}}}},async batch(statements){sql.exec('BEGIN');try{for(const [i,s] of statements.entries()){if(failBatch&&i===1)throw Error('simulated DB failure');sql.prepare(s.query).run(...s.params);}sql.exec('COMMIT');}catch(e){sql.exec('ROLLBACK');throw e;}}};
 const objects=new Map();const FILES={async put(key,value,opts){if(failR2)throw Error('simulated R2 failure');objects.set(key,{value:Buffer.from(value),opts});},async head(key){return objects.get(key)??null;}};
 const env={DB,FILES,RESULT_SERVER_TOKEN:'test-secret'};
 const send=(route,method='GET',data,token='test-secret')=>worker.fetch(new Request('https://receiver.example/'+route,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})}),env);
 const fetcher=(url,init)=>worker.fetch(new Request(url,init),env);
 return {sql,objects,env,send,fetcher,failBatch:v=>failBatch=v,failR2:v=>failR2=v};
}
function payload(mode='test',runId='100-1',count=12){const ranking=Array.from({length:count},(_,i)=>({userId:String(i+100),id:String(i+200),rank:i+1,username:'u'+i,displayName:'名前'+i,elapsedMs:i,distanceMs:i,timeJst:'03:34:00.000'}));return {runId,report:{day,runId,mode,ranking,participants:count,validPosts:count,pages:1,paginationExhausted:true,publication:{winner:{state:'posted',id:'123'},top:'disabled'}},csv:'rank\n',png:'iVBORw0KGgo='};}
test('Cloudflare API is compatible with existing sender; separates all eight tables and R2 prefixes',async()=>{
 const f=fixture();try{const c={receiver:'https://receiver.example',token:'test-secret',timeoutMs:2000,deliveryAttempts:1,mode:'test',claimScope:'github-100'};
 assert.equal(await claim(c,day,'winner','100-1',f.fetcher),true);assert.equal(await claim(c,day,'winner','100-2',f.fetcher),false);assert.equal(await claim({...c,claimScope:'github-101'},day,'winner','101-1',f.fetcher),true);
 assert.equal(await claim({...c,mode:'live'},day,'winner','live-1',f.fetcher),true);
 const j=payload();j.csv=csvFor(j.report);await deliver(c,j.report,{csv:j.csv,png:Buffer.from(j.png,'base64')},j.runId,f.fetcher);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM test_rankings').get().n,12);assert.equal(f.sql.prepare('SELECT count(*) n FROM rankings').get().n,0);
 assert.equal(f.sql.prepare('SELECT post_id FROM test_posts WHERE kind=\'winner\'').get().post_id,'123');assert.equal(f.sql.prepare('SELECT count(*) n FROM test_claims').get().n,2);
 const stored=f.sql.prepare('SELECT * FROM test_rankings WHERE rank=2').get();assert.deepEqual({...stored},{day,run_id:j.runId,user_id:'101',post_id:'201',rank:2,username:'u1',display_name:'名前1',elapsed_ms:1});
 const row=f.sql.prepare('SELECT * FROM test_results').get();assert.deepEqual(JSON.parse(f.objects.get(row.report_key).value.toString()),compactReport(j.report));assert.equal(f.objects.get(row.csv_key).value.toString(),j.csv);assert.equal(j.csv.split('\n')[0],'rank,user_id,username,post_id,elapsed_ms');assert.ok(row.png_key.startsWith('test/'));assert.ok(f.objects.get(row.png_key).value.equals(Buffer.from(j.png,'base64')));
 const live=payload('live','live-1');assert.equal((await f.send('results/'+day,'PUT',live)).status,201);assert.equal(f.sql.prepare('SELECT count(*) n FROM rankings').get().n,12);assert.equal(f.sql.prepare('SELECT count(*) n FROM posts').get().n,2);assert.equal(f.sql.prepare('SELECT count(*) n FROM claims').get().n,1);
 assert.equal((await f.send('health')).status,200);
 }finally{f.sql.close();}
});
test('Cloudflare receiver rejects unauthorized, malformed, oversized and cross-mode requests',async()=>{const f=fixture();try{
 const j=payload();assert.equal((await f.send('test/results/'+day,'PUT',j,'wrong')).status,401);assert.equal((await f.send('results/'+day,'PUT',j)).status,400);assert.equal((await f.send('test/results/'+day,'PUT',payload('live'))).status,400);assert.equal((await f.send('test/results/'+day,'PUT',{...j,png:'bad!'})).status,400);assert.equal((await f.send('test/results/2026-02-30','PUT',j)).status,404);assert.equal((await f.send('test/claims/'+day+'/winner','POST',{runId:'x'})).status,400);f.env.MAX_BODY_BYTES='10';assert.equal((await f.send('test/results/'+day,'PUT',j)).status,413);assert.equal(f.objects.size,0);
 }finally{f.sql.close();}});
test('Cloudflare snapshots are idempotent; conflicting payload cannot overwrite accepted data',async()=>{const f=fixture();try{
 const j=payload();assert.equal((await f.send('test/results/'+day,'PUT',j)).status,201);assert.equal((await f.send('test/results/'+day,'PUT',j)).status,200);assert.equal((await f.send('test/results/'+day,'PUT',{...j,csv:'different'})).status,409);assert.equal(f.objects.size,3);
 const k=payload('test','100-2',0);k.png=null;assert.equal((await f.send('test/results/'+day,'PUT',k)).status,201);assert.equal(f.sql.prepare('SELECT png_key FROM test_results WHERE run_id=?').get(k.runId).png_key,null);
 }finally{f.sql.close();}});
test('R2 and D1 failures leave no incomplete indexed snapshot; retry restores it',async()=>{const f=fixture();try{
 const j=payload();f.failR2(true);assert.equal((await f.send('test/results/'+day,'PUT',j)).status,503);assert.equal(f.sql.prepare('SELECT count(*) n FROM test_results').get().n,0);f.failR2(false);f.failBatch(true);assert.equal((await f.send('test/results/'+day,'PUT',j)).status,503);assert.equal(f.sql.prepare('SELECT count(*) n FROM test_results').get().n,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM test_rankings').get().n,0);f.failBatch(false);assert.equal((await f.send('test/results/'+day,'PUT',j)).status,201);assert.equal(f.objects.size,3);
 }finally{f.sql.close();}});
test('concurrent duplicate claims and competing snapshots have one accepted winner',async()=>{const f=fixture();try{
 const route='claims/'+day+'/winner';const replies=await Promise.all([f.send(route,'POST',{runId:'a'}),f.send(route,'POST',{runId:'b'})]);assert.deepEqual(replies.map(r=>r.status).sort(),[201,409]);
 const j=payload(),route2='test/results/'+day;const results=await Promise.all([f.send(route2,'PUT',j),f.send(route2,'PUT',{...j,csv:'other'})]);assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);const r=f.sql.prepare('SELECT csv_key FROM test_results').get();assert.equal(f.objects.get(r.csv_key).value.toString(),results[0].status===201?j.csv:'other');
 }finally{f.sql.close();}});

test('compact D1 migration preserves existing live and test rankings and indexes',()=>{
 const sql=new DatabaseSync(':memory:');try{
  sql.exec('PRAGMA foreign_keys=ON;'+schema);
  for(const prefix of ['', 'test_']){
   sql.prepare(`INSERT INTO ${prefix}results VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(day,'old-1','digest',1,1,1,1,null,'report','csv',null,'2026-12-06T00:00:00Z');
   sql.prepare(`INSERT INTO ${prefix}rankings VALUES (?,?,?,?,?,?,?,?,?,?)`).run(day,'old-1','100','200',1,'u','名前',-5,5,'03:33:59.995');
  }
  sql.exec(compactSchema);
  for(const prefix of ['', 'test_']){
   const table=prefix+'rankings';
   assert.deepEqual(sql.prepare(`PRAGMA table_info(${table})`).all().map(row=>row.name),['day','run_id','user_id','post_id','rank','username','display_name','elapsed_ms']);
   assert.deepEqual({...sql.prepare(`SELECT * FROM ${table}`).get()},{day,run_id:'old-1',user_id:'100',post_id:'200',rank:1,username:'u',display_name:'名前',elapsed_ms:-5});
   const indexes=sql.prepare(`PRAGMA index_list(${table})`).all().map(row=>row.name);
   assert.ok(indexes.includes(table+'_rank'));assert.ok(indexes.includes(table+'_user'));
  }
  assert.equal(sql.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{sql.close();}
});

test('receiver accepts compact snapshots and rejects inconsistent legacy distances',async()=>{const f=fixture();try{
 const j=payload('test','compact-1');j.report=compactReport(j.report);j.csv=csvFor(j.report);
 assert.equal((await f.send('test/results/'+day,'PUT',j)).status,201);
 assert.equal((await f.send('test/results/'+day,'PUT',j)).status,200);
 const old=payload('test','legacy-1');old.report.ranking[0].distanceMs=99;
 assert.equal((await f.send('test/results/'+day,'PUT',old)).status,400);
 }finally{f.sql.close();}});

test('observation claims are independent, live-only and unique per day',async()=>{const f=fixture();try{
 const route='claims/'+day+'/observation';
 const replies=await Promise.all([f.send(route,'POST',{runId:'a'}),f.send(route,'POST',{runId:'b'})]);
 assert.deepEqual(replies.map(r=>r.status).sort(),[201,409]);
 assert.equal((await f.send('test/'+route,'POST',{runId:'a',claimScope:'test'})).status,404);
 assert.equal((await f.send('claims/'+day+'/winner','POST',{runId:'a'})).status,201);
 assert.equal((await f.send('claims/2026-12-07/observation','POST',{runId:'a'})).status,201);
}finally{f.sql.close();}});

test('individual winner reservations isolate users, test scopes, and legacy claims',async()=>{const f=fixture();try{
 const route='claims/'+day+'/winner-1';
 const replies=await Promise.all([f.send(route,'POST',{runId:'a'}),f.send(route,'POST',{runId:'b'})]);
 assert.deepEqual(replies.map(r=>r.status).sort(),[201,409]);
 assert.equal((await f.send('claims/'+day+'/winner-2','POST',{runId:'a'})).status,201);
 assert.equal((await f.send('claims/'+day+'/winner','POST',{runId:'a'})).status,409);
 assert.equal((await f.send('test/'+route,'POST',{runId:'a',claimScope:'t'})).status,201);
 assert.equal((await f.send('test/'+route,'POST',{runId:'b',claimScope:'t'})).status,409);
 assert.equal((await f.send('test/'+route,'POST',{runId:'b',claimScope:'u'})).status,201);
 assert.equal((await f.send('claims/2026-12-07/winner','POST',{runId:'a'})).status,201);
 assert.equal((await f.send('claims/2026-12-07/winner-1','POST',{runId:'b'})).status,409);
}finally{f.sql.close();}});

test('flying posts are stored separately, preserve same-user attempts and isolate live/test runs',async()=>{const f=fixture();try{
 for(const mode of ['test','live']){
  const j=payload(mode,'flying-1',1);j.report.flyingPosts=[{userId:'100',id:'800',elapsedMs:-10,username:'u0'},{userId:'100',id:'801',elapsedMs:-1,username:'u0'}];
  const p=mode==='test'?'test_':'',route=(p?'test/':'')+'results/'+day;
  assert.equal((await f.send(route,'PUT',j)).status,201);assert.equal((await f.send(route,'PUT',j)).status,200);
  assert.equal(f.sql.prepare('SELECT participants FROM '+p+'results').get().participants,1);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM '+p+'rankings').get().n,1);
  assert.deepEqual(f.sql.prepare('SELECT elapsed_ms FROM '+p+'flying_posts ORDER BY elapsed_ms').all().map(x=>x.elapsed_ms),[-10,-1]);
  const saved=f.sql.prepare('SELECT report_key FROM '+p+'results').get();assert.equal(JSON.parse(f.objects.get(saved.report_key).value.toString()).flyingPosts.length,2);
 }
}finally{f.sql.close();}});
test('receiver rejects nonnegative, duplicate and malformed flying posts',async()=>{const f=fixture();try{
 const j=payload('test','bad-flying',1),row={userId:'100',id:'800',elapsedMs:-1};
 for(const flyingPosts of [[{...row,elapsedMs:0}],[row,row],[{...row,id:j.report.ranking[0].id}],[{...row,userId:'bad'}],null]){
  j.report.flyingPosts=flyingPosts;assert.equal((await f.send('test/results/'+day,'PUT',j)).status,400);
 }
 assert.equal(f.objects.size,0);
}finally{f.sql.close();}});
