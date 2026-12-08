import { Buffer } from 'node:buffer';
import { timingSafeEqual, createHash } from 'node:crypto';
const json=(status,data={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const okId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v);
const numericId=v=>typeof v==='string'&&/^\d{1,30}$/.test(v);
const okDay=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const winnerKind=v=>typeof v==='string'&&/^winner-\d{1,30}$/.test(v);
const kindOk=v=>v==='winner'||v==='top'||v==='error'||v==='observation'||winnerKind(v);
class BadRequest extends Error {constructor(status,message){super(message);this.status=status;}}
function auth(request,env){const a=Buffer.from(request.headers.get('authorization')||''),b=Buffer.from('Bearer '+env.RESULT_SERVER_TOKEN);return a.length===b.length&&timingSafeEqual(a,b);}
async function body(request,limit){
 if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))throw new BadRequest(415,'json_required');
 if(Number(request.headers.get('content-length'))>limit)throw new BadRequest(413,'body_too_large');
 if(!request.body)throw new BadRequest(400,'missing_body');
 const reader=request.body.getReader(),chunks=[];let total=0;
 try{for(;;){const {value,done}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit){await reader.cancel();throw new BadRequest(413,'body_too_large');}chunks.push(value);}}finally{reader.releaseLock();}
 const bytes=Buffer.concat(chunks,total);try{return JSON.parse(bytes.toString('utf8'));}catch{throw new BadRequest(400,'invalid_json');}
}
function validate(j,day,mode){
 const r=j?.report;
 if(!okId(j?.runId)||r?.day!==day||r.mode!==mode||r.runId!==j.runId||typeof j.csv!=='string'||!(j.png===null||typeof j.png==='string')||!Array.isArray(r.ranking)||r.ranking.length>5000)throw new BadRequest(400,'invalid_snapshot');
 if(r.participants!==undefined&&r.participants!==r.ranking.length)throw new BadRequest(400,'participant_mismatch');
 const seen=new Set();for(const row of r.ranking){
  if(!numericId(row?.userId)||!numericId(row.id)||!Number.isSafeInteger(row.rank)||row.rank<1||row.rank>r.ranking.length||!Number.isSafeInteger(row.elapsedMs)||(Object.hasOwn(row,'distanceMs')&&row.distanceMs!==Math.abs(row.elapsedMs))||seen.has(row.userId))throw new BadRequest(400,'invalid_ranking');seen.add(row.userId);
 }
 const flying=r.flyingPosts===undefined?[]:r.flyingPosts;
 if(!Array.isArray(flying)||flying.length>5000)throw new BadRequest(400,'invalid_flying_posts');
 const postIds=new Set(r.ranking.map(row=>row.id));
 for(const row of flying){
  if(!numericId(row?.userId)||!numericId(row.id)||!Number.isSafeInteger(row.elapsedMs)||row.elapsedMs>=0||postIds.has(row.id))throw new BadRequest(400,'invalid_flying_post');
  postIds.add(row.id);
 }
 let png=null;
 if(j.png!==null){if(!/^[A-Za-z0-9+/]*={0,2}$/.test(j.png)||j.png.length%4!==0)throw new BadRequest(400,'invalid_png');png=Buffer.from(j.png,'base64');if(png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw new BadRequest(400,'invalid_png');}
 return png;
}
const str=v=>typeof v==='string'?v:null;
const int=v=>Number.isSafeInteger(v)?v:null;
async function store(env,j,day,mode){
 const png=validate(j,day,mode),r=j.report,p=mode==='test'?'test_':'',db=env.DB;
 // Hash canonical payload used by the existing client. Keys include the digest, so
 // competing deliveries cannot overwrite the R2 files of an accepted snapshot.
 const report=JSON.stringify(r),hash=createHash('sha256');
 for(const part of [report,j.csv,j.png]){if(part===null){hash.update('null:');continue;}hash.update(String(Buffer.byteLength(part))+':');hash.update(part);}
 const digest=hash.digest('hex');
 const get=()=>db.prepare(`SELECT digest FROM ${p}results WHERE day=? AND run_id=?`).bind(day,j.runId).first();
 const existing=await get();if(existing)return existing.digest===digest?json(200,{alreadyStored:true,table:p+'results'}):json(409,{error:'snapshot_conflict'});
 const base=`${mode}/${day}/${j.runId}/${digest}/`,reportKey=base+'report.json',csvKey=base+'ranking.csv',pngKey=png?base+'ranking.png':null;
 // Finish R2 before committing the D1 index; never expose a row with missing objects.
 await Promise.all([env.FILES.put(reportKey,report,{httpMetadata:{contentType:'application/json; charset=utf-8'}}),env.FILES.put(csvKey,j.csv,{httpMetadata:{contentType:'text/csv; charset=utf-8'}}),...(png?[env.FILES.put(pngKey,png,{httpMetadata:{contentType:'image/png'}})]:[])]);
 const statements=[db.prepare(`INSERT INTO ${p}results VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(day,j.runId,digest,r.ranking.length,int(r.validPosts),int(r.pages),r.paginationExhausted===true?1:0,str(r.stopReason),reportKey,csvKey,pngKey,new Date().toISOString())];
 // 10 rows × 8 bound parameters = 80, below D1's per-statement limit.
 for(let i=0;i<r.ranking.length;i+=10){const rows=r.ranking.slice(i,i+10);statements.push(db.prepare(`INSERT INTO ${p}rankings (day,run_id,user_id,post_id,rank,username,display_name,elapsed_ms) VALUES ${rows.map(()=>'(?,?,?,?,?,?,?,?)').join(',')}`).bind(...rows.flatMap(row=>[day,j.runId,row.userId,row.id,row.rank,str(row.username),str(row.displayName),row.elapsedMs])));}
 const flying=r.flyingPosts??[];
 for(let i=0;i<flying.length;i+=10){const rows=flying.slice(i,i+10);statements.push(db.prepare(`INSERT INTO ${p}flying_posts (day,run_id,user_id,post_id,username,display_name,elapsed_ms) VALUES ${rows.map(()=>'(?,?,?,?,?,?,?)').join(',')}`).bind(...rows.flatMap(row=>[day,j.runId,row.userId,row.id,str(row.username),str(row.displayName),row.elapsedMs])));}
 for(const kind of ['winner','top']){const value=r.publication?.[kind];if(value===undefined)continue;const state=typeof value==='string'?value:str(value?.state)||'unknown';statements.push(db.prepare(`INSERT INTO ${p}posts VALUES (?,?,?,?,?,?)`).bind(day,j.runId,kind,state,str(value?.id),JSON.stringify(value)));}
 try{await db.batch(statements);}catch(e){const prev=await get();if(prev)return prev.digest===digest?json(200,{alreadyStored:true,table:p+'results'}):json(409,{error:'snapshot_conflict'});throw e;}
 return json(201,{table:p+'results'});
}
export default {async fetch(request,env){
 try{
  if(!env.RESULT_SERVER_TOKEN||!env.DB||!env.FILES)return json(503,{error:'receiver_not_configured'});
  if(!auth(request,env))return json(401,{error:'unauthorized'});
  const p=new URL(request.url).pathname.split('/').filter(Boolean),test=p[0]==='test';if(test)p.shift();const mode=test?'test':'live',prefix=test?'test_':'';
  if(!test&&p.length===1&&p[0]==='health'&&request.method==='GET'){await env.DB.prepare('SELECT 1 AS ok').first();await env.FILES.head('__health_probe__');return json(200,{ok:true});}
  const [type,day,kind]=p;if(!okDay(day))return json(404,{error:'not_found'});
  const limit=Number(env.MAX_BODY_BYTES||20000000);if(!Number.isSafeInteger(limit)||limit<1||limit>20000000)return json(503,{error:'invalid_body_limit'});
  if(type==='claims'&&p.length===3&&kindOk(kind)&&request.method==='POST'){
   const j=await body(request,Math.min(limit,4096));if(!okId(j?.runId)||(test&&!okId(j.claimScope)))return json(400,{error:'invalid_claim'});
   if(winnerKind(kind)){
    const scope=test?'test:'+j.claimScope:'live',userId=kind.slice(7);
    const legacy=test?"SELECT 1 FROM test_claims WHERE day=? AND claim_scope=? AND kind='winner'":"SELECT 1 FROM claims WHERE day=? AND kind='winner'";
    const result=await env.DB.prepare(`INSERT INTO winner_claims SELECT ?,?,?,?,? WHERE NOT EXISTS (${legacy}) ON CONFLICT DO NOTHING`)
     .bind(day,scope,userId,j.runId,new Date().toISOString(),day,...(test?[j.claimScope]:[])).run();
    return json(result.meta.changes===1?201:409);
   }
   if(kind==='winner'){
    const scope=test?'test:'+j.claimScope:'live';
    const values=[day,...(test?[j.claimScope]:[]),kind,j.runId,new Date().toISOString()];
    const result=await env.DB.prepare(`INSERT INTO ${prefix}claims SELECT ${values.map(()=>'?').join(',')} WHERE NOT EXISTS (SELECT 1 FROM winner_claims WHERE day=? AND scope=?) ON CONFLICT DO NOTHING`).bind(...values,day,scope).run();
    return json(result.meta.changes===1?201:409);
   }
   if(kind==='observation'){
    if(test)return json(404,{error:'not_found'});
    const result=await env.DB.prepare('INSERT INTO observation_claims VALUES (?,?,?) ON CONFLICT DO NOTHING').bind(day,j.runId,new Date().toISOString()).run();
    return json(result.meta.changes===1?201:409);
   }
   if(kind==='error'){
    const scope=test?'test:'+j.claimScope:'live';
    // A previous confirmed live image suppresses even a later failed rerun.
    const statement=test
     ? 'INSERT INTO error_claims VALUES (?,?,?,?) ON CONFLICT DO NOTHING'
     : "INSERT INTO error_claims SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM posts WHERE day=? AND kind='top' AND state='posted') ON CONFLICT DO NOTHING";
    const values=[day,scope,j.runId,new Date().toISOString(),...(!test?[day]:[])];
    const result=await env.DB.prepare(statement).bind(...values).run();
    return json(result.meta.changes===1?201:409);
   }
   const values=[day,...(test?[j.claimScope]:[]),kind,j.runId,new Date().toISOString()];
   const result=await env.DB.prepare(`INSERT INTO ${prefix}claims VALUES (${values.map(()=>'?').join(',')}) ON CONFLICT DO NOTHING`).bind(...values).run();
   return json(result.meta.changes===1?201:409);
  }
  if(type==='results'&&p.length===2&&request.method==='PUT')return await store(env,await body(request,limit),day,mode);
  return json(404,{error:'not_found'});
 }catch(e){if(e instanceof BadRequest)return json(e.status,{error:e.message});console.error('Receiver storage failure');return json(503,{error:'storage_unavailable'});}
}};
