// Run behind an HTTPS reverse proxy. No X secrets are needed on this server.
import {DatabaseSync} from 'node:sqlite';
import {accessSync,writeFileSync} from 'node:fs';
import http from 'node:http';import fs from 'node:fs/promises';import path from 'node:path';import {timingSafeEqual,randomUUID} from 'node:crypto';
const token=process.env.RESULT_SERVER_TOKEN;if(!token)throw Error('RESULT_SERVER_TOKEN required');const root=path.resolve(process.env.STORAGE_DIR||'stored-results');const max=Number(process.env.MAX_BODY_BYTES||20000000);const port=Number(process.env.PORT||8787);const auth=Buffer.from(`Bearer ${token}`);await fs.mkdir(root,{recursive:true});
// Test rows and reservations are separate from the existing live filesystem.
const dbPath=path.join(root,'tests.sqlite3');
const db=new DatabaseSync(dbPath);await fs.chmod(dbPath,0o600);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS winner_claims (
 day TEXT NOT NULL, scope TEXT NOT NULL, user_id TEXT NOT NULL, run_id TEXT NOT NULL, claimed_at TEXT NOT NULL,
 PRIMARY KEY(day,scope,user_id)
);
CREATE TABLE IF NOT EXISTS error_claims (
 day TEXT NOT NULL, scope TEXT NOT NULL, run_id TEXT NOT NULL, claimed_at TEXT NOT NULL,
 PRIMARY KEY(day,scope)
);
CREATE TABLE IF NOT EXISTS test_results (
 day TEXT NOT NULL, run_id TEXT NOT NULL, report_json TEXT NOT NULL,
 ranking_csv TEXT NOT NULL, ranking_png BLOB, received_at TEXT NOT NULL,
 PRIMARY KEY(day,run_id)
);
CREATE TABLE IF NOT EXISTS test_claims (
 day TEXT NOT NULL, claim_scope TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('winner','top')),
 run_id TEXT NOT NULL, claimed_at TEXT NOT NULL,
 PRIMARY KEY(day,claim_scope,kind)
);`);
const testClaim=db.prepare('INSERT OR IGNORE INTO test_claims VALUES (?,?,?,?,?)');
const testInsert=db.prepare('INSERT OR IGNORE INTO test_results VALUES (?,?,?,?,?,?)');
const testGet=db.prepare('SELECT report_json,ranking_csv,ranking_png FROM test_results WHERE day=? AND run_id=?');
const reply=(res,status,body={})=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
async function body(req){let n=0;const chunks=[];for await(const b of req){n+=b.length;if(n>max)throw Error('oversize');chunks.push(b);}return JSON.parse(Buffer.concat(chunks));}
const dayOk=d=>/^\d{4}-\d{2}-\d{2}$/.test(d);const runOk=r=>typeof r==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(r);
http.createServer(async(req,res)=>{try{const got=Buffer.from(req.headers.authorization||'');if(got.length!==auth.length||!timingSafeEqual(got,auth))return reply(res,401);const p=new URL(req.url,'http://local').pathname.split('/').filter(Boolean);const test=p[0]==='test';if(test)p.shift();const [type,day,kind]=p;if(!dayOk(day??''))return reply(res,404);
 if(type==='claims'&&req.method==='POST'&&p.length===3&&/^winner-\d{1,30}$/.test(kind)){
  const j=await body(req);if(!runOk(j.runId)||(test&&!runOk(j.claimScope)))return reply(res,400);
  const scope=test?'test:'+j.claimScope:'live';
  if(test){
   if(db.prepare("SELECT 1 FROM test_claims WHERE day=? AND claim_scope=? AND kind='winner'").get(day,j.claimScope))return reply(res,409);
  }else{
   try{accessSync(path.join(root,day,'claims','winner.json'));return reply(res,409);}catch(err){if(err.code!=='ENOENT')throw err;}
  }
  const result=db.prepare('INSERT OR IGNORE INTO winner_claims VALUES (?,?,?,?,?)').run(day,scope,kind.slice(7),j.runId,new Date().toISOString());
  return reply(res,result.changes===1?201:409);
 }
 if(type==='claims'&&req.method==='POST'&&p.length===3&&kind==='error'){
  const j=await body(req);if(!runOk(j.runId)||(test&&!runOk(j.claimScope)))return reply(res,400);
  if(!test){
   const runs=await fs.readdir(path.join(root,day,'runs')).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
   for(const run of runs){
    let snapshot;try{snapshot=JSON.parse(await fs.readFile(path.join(root,day,'runs',run,'snapshot','report.json'),'utf8'));}catch(e){if(e.code==='ENOENT')continue;throw e;}
    if(snapshot.publication?.top?.state==='posted')return reply(res,409);
   }
  }
  const r=db.prepare('INSERT OR IGNORE INTO error_claims VALUES (?,?,?,?)').run(day,test?'test:'+j.claimScope:'live',j.runId,new Date().toISOString());
  return reply(res,r.changes===1?201:409);
 }
 if(test){
  if(type==='claims'&&req.method==='POST'&&p.length===3&&['winner','top'].includes(kind)){
   const j=await body(req);if(!runOk(j.runId)||!runOk(j.claimScope))return reply(res,400);
   if(kind==='winner'&&db.prepare('SELECT 1 FROM winner_claims WHERE day=? AND scope=? LIMIT 1').get(day,'test:'+j.claimScope))return reply(res,409);
   const r=testClaim.run(day,j.claimScope,kind,j.runId,new Date().toISOString());return reply(res,r.changes===1?201:409);
  }
  if(type==='results'&&req.method==='PUT'&&p.length===2){
   const j=await body(req);if(!runOk(j.runId)||j.report?.day!==day||j.report?.mode!=='test'||j.report?.runId!==j.runId||typeof j.csv!=='string'||!(j.png===null||typeof j.png==='string'))return reply(res,400);
   const png=j.png===null?null:Buffer.from(j.png,'base64');if(png&&png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')return reply(res,400);
   const json=JSON.stringify(j.report);const r=testInsert.run(day,j.runId,json,j.csv,png,new Date().toISOString());
   if(r.changes===1)return reply(res,201,{table:'test_results'});
   const prev=testGet.get(day,j.runId);const equal=prev.report_json===json&&prev.ranking_csv===j.csv&&(png===null?prev.ranking_png===null:prev.ranking_png!==null&&Buffer.from(prev.ranking_png).equals(png));
   return reply(res,equal?200:409,equal?{alreadyStored:true,table:'test_results'}:{error:'snapshot_conflict'});
  }
  return reply(res,404);
 }
if(type==='claims'&&req.method==='POST'&&p.length===3&&['winner','top','observation'].includes(kind)){const j=await body(req);if(!runOk(j.runId))return reply(res,400);const dir=path.join(root,day,'claims');await fs.mkdir(dir,{recursive:true});if(kind==='winner'&&db.prepare('SELECT 1 FROM winner_claims WHERE day=? AND scope=? LIMIT 1').get(day,'live'))return reply(res,409);try{const file=path.join(dir,kind+'.json'),data=JSON.stringify({runId:j.runId,time:new Date().toISOString()}),options={flag:'wx',mode:0o600};if(kind==='winner')writeFileSync(file,data,options);else await fs.writeFile(file,data,options);}catch(e){if(e.code==='EEXIST')return reply(res,409);throw e;}return reply(res,201);}
 if(type==='results'&&req.method==='PUT'&&p.length===2){const j=await body(req);if(!runOk(j.runId)||j.report?.day!==day||(j.report?.mode!==undefined&&j.report.mode!=='live')||typeof j.csv!=='string'||!(j.png===null||typeof j.png==='string'))return reply(res,400);const dir=path.join(root,day,'runs',j.runId);await fs.mkdir(dir,{recursive:true});const tmp=path.join(dir,'.'+randomUUID());await fs.mkdir(tmp);try{await fs.writeFile(path.join(tmp,'report.json'),JSON.stringify(j.report,null,2));await fs.writeFile(path.join(tmp,'ranking.csv'),j.csv);if(j.png!==null){const png=Buffer.from(j.png,'base64');if(png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')return reply(res,400);await fs.writeFile(path.join(tmp,'ranking.png'),png);}const final=path.join(dir,'snapshot');try{await fs.rename(tmp,final);}catch(e){if(['EEXIST','ENOTEMPTY'].includes(e.code)){const names=(await fs.readdir(tmp)).sort(),previous=(await fs.readdir(final)).sort();if(JSON.stringify(names)!==JSON.stringify(previous))return reply(res,409,{error:'snapshot_conflict'});for(const name of names)if(!(await fs.readFile(path.join(tmp,name))).equals(await fs.readFile(path.join(final,name))))return reply(res,409,{error:'snapshot_conflict'});return reply(res,200,{alreadyStored:true});}throw e;}return reply(res,201);}finally{await fs.rm(tmp,{recursive:true,force:true});}}
 return reply(res,404);}catch(e){return reply(res,e.message==='oversize'?413:400);}}).listen(port,'127.0.0.1',function(){console.log(`Receiver listening on 127.0.0.1:${this.address().port}`)});
