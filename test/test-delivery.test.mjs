import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {claim,deliver} from '../src/delivery.mjs';
const day='2026-12-06';
test('test client routes claims and results separately',async()=>{
 const calls=[];const c={mode:'test',claimScope:'github-123',receiver:'https://example.test',token:'mock',timeoutMs:1000};
 const f=async(url,o)=>{calls.push([url.pathname,JSON.parse(o.body)]);return new Response('{}',{status:201})};
 await claim(c,day,'winner','123-1',f);await deliver(c,{day,mode:'test',runId:'123-1'},{csv:'x'},'123-1',f);
 assert.deepEqual(calls.map(x=>x[0]),[`/test/claims/${day}/winner`,`/test/results/${day}`]);assert.equal(calls[0][1].claimScope,'github-123');
 await assert.rejects(claim({...c,claimScope:undefined},day,'winner','123-1',f),/scope/);
});
test('receiver: SQLite test table, idempotency, separate reservations, no live contamination', {timeout:15000},async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'334-db-'));const token='test-token';
 const child=spawn(process.execPath,['scripts/receiver.mjs'],{env:{...process.env,PORT:'0',STORAGE_DIR:root,RESULT_SERVER_TOKEN:token},stdio:['ignore','pipe','pipe']});
 try{
  const port=await new Promise((resolve,reject)=>{let out='';child.stdout.on('data',b=>{out+=b;const m=out.match(/127\.0\.0\.1:(\d+)/);if(m)resolve(Number(m[1]));});child.once('error',reject);child.once('exit',code=>reject(Error(`receiver exited ${code}`)));});
  const send=(route,method,data,auth=token)=>fetch(`http://127.0.0.1:${port}/${route}`,{method,headers:{Authorization:`Bearer ${auth}`,'Content-Type':'application/json'},body:JSON.stringify(data)});
  const png=Buffer.from('89504e470d0a1a0a','hex');
  const payload={runId:'100-1',report:{day,runId:'100-1',mode:'test',ranking:[]},csv:'rank\n',png:png.toString('base64')};
  assert.equal((await send(`results/${day}`,'PUT',payload)).status,400);
  assert.equal((await send(`test/results/${day}`,'PUT',payload,'wrong')).status,401);
  assert.equal((await send(`test/results/${day}`,'PUT',payload)).status,201);
  assert.equal((await send(`test/results/${day}`,'PUT',payload)).status,200);
  assert.equal((await send(`test/results/${day}`,'PUT',{...payload,csv:'different'})).status,409);
  assert.equal((await send(`test/results/${day}`,'PUT',{...payload,report:{...payload.report,mode:'live'}})).status,400);
  assert.equal((await send(`test/results/${day}`,'PUT',{...payload,runId:'100-2',report:{...payload.report,runId:'100-2'},png:null})).status,201);
  const reservation={runId:'100-1',claimScope:'github-100'};
  assert.equal((await send(`test/claims/${day}/winner`,'POST',reservation)).status,201);
  assert.equal((await send(`test/claims/${day}/winner`,'POST',{...reservation,runId:'100-2'})).status,409);
  assert.equal((await send(`test/claims/${day}/top`,'POST',reservation)).status,201);
  assert.equal((await send(`test/claims/${day}/winner`,'POST',{runId:'101-1',claimScope:'github-101'})).status,201);
  await assert.rejects(fs.stat(path.join(root,day)),{code:'ENOENT'});
  assert.equal((await send(`claims/${day}/winner`,'POST',{runId:'live-1'})).status,201);
  assert.equal((await send(`claims/${day}/observation`,'POST',{runId:'live-1'})).status,201);
  assert.equal((await send(`claims/${day}/observation`,'POST',{runId:'live-2'})).status,409);
  assert.equal((await send(`test/claims/${day}/observation`,'POST',reservation)).status,404);
  assert.equal((await send(`claims/${day}/winner-1`,'POST',{runId:'live-2'})).status,409);
  assert.equal((await send('claims/2026-12-07/winner-1','POST',{runId:'live-2'})).status,201);
  assert.equal((await send('claims/2026-12-07/winner-1','POST',{runId:'live-3'})).status,409);
  assert.equal((await send('claims/2026-12-07/winner-2','POST',{runId:'live-3'})).status,201);
  assert.equal((await send('claims/2026-12-07/winner','POST',{runId:'live-3'})).status,409);
  assert.equal((await send(`test/claims/${day}/winner-1`,'POST',reservation)).status,409);
  assert.equal((await send(`test/claims/${day}/winner-1`,'POST',{runId:'new',claimScope:'new'})).status,201);
  const live={...payload,runId:'live-1',report:{...payload.report,runId:'live-1',mode:'live'}};
  assert.equal((await send(`results/${day}`,'PUT',live)).status,201);
  const db=new DatabaseSync(path.join(root,'tests.sqlite3'),{readOnly:true});try{
   const rows=db.prepare('SELECT * FROM test_results ORDER BY run_id').all();assert.equal(rows.length,2);assert.equal(rows[0].day,day);assert.ok(Buffer.from(rows[0].ranking_png).equals(png));assert.equal(rows[1].ranking_png,null);
   assert.equal(db.prepare('SELECT count(*) AS n FROM test_claims').get().n,3);
  }finally{db.close();}
  assert.equal(JSON.parse(await fs.readFile(path.join(root,day,'runs','live-1','snapshot','report.json'))).mode,'live');
 }finally{if(child.exitCode===null){child.kill();await once(child,'exit');}await fs.rm(root,{recursive:true,force:true});}
});
