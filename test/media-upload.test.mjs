import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Publisher} from '../src/publish.mjs';
import {settings} from '../src/settings.mjs';
const definition={operation:'CreateTweet',queryId:'abcdefghijklmnopqrstuv',features:{flag:true}};
const id='2129624658085658624';
const json=(body,status)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json;charset=utf-8'}});
test('chunked PNG upload follows observed status codes and preserves bytes and string ID',async()=>{
 const png=Buffer.from([137,80,78,71,13,10,26,10,255,0]),calls=[],parts=[];
 const c={...settings({}),mediaChunkBytes:4};
 const p=new Publisher(definition,{},c,async(u,o)=>{
  const url=new URL(u),q=url.searchParams,cmd=q.get('command');calls.push(cmd);
  assert.equal(url.origin,'https://upload.x.com');assert.equal(url.pathname,'/i/media/upload.json');assert.equal(o.method,'POST');
  if(cmd==='INIT'){assert.equal(q.get('total_bytes'),String(png.length));assert.equal(q.get('media_type'),'image/png');assert.equal(q.get('media_category'),'tweet_image');assert.equal(o.body,undefined);return json({media_id_string:id},202);}
  if(cmd==='APPEND'){assert.equal(q.get('media_id'),id);assert.equal(q.get('segment_index'),String(parts.length));const part=o.body.get('media');assert.equal(part.type,'application/octet-stream');assert.equal(part.name,'blob');parts.push(Buffer.from(await part.arrayBuffer()));return new Response(null,{status:204,headers:{'content-type':'text/html;charset=utf-8'}});}
  assert.equal(cmd,'FINALIZE');assert.equal(q.get('media_id'),id);assert.equal(q.get('original_md5'),createHash('md5').update(png).digest('hex'));assert.equal(o.body,undefined);
  return json({media_id_string:id,image:{image_type:'image/png'}},201);
 });
 assert.equal(await p.upload(png),id);assert.deepEqual(calls,['INIT','APPEND','APPEND','APPEND','FINALIZE']);assert.deepEqual(Buffer.concat(parts),png);
});
for(const status of [401,403,429,200])test('APPEND HTTP '+status+' prevents FINALIZE',async()=>{
 const calls=[],p=new Publisher(definition,{},settings({}),async(u)=>{
  const cmd=new URL(u).searchParams.get('command');calls.push(cmd);
  return cmd==='INIT'?json({media_id_string:id},202):new Response(null,{status});
 });
 await assert.rejects(p.upload(Buffer.from('image')),new RegExp(String(status)));assert.deepEqual(calls,['INIT','APPEND']);
});
test('FINALIZE requires matching ID and completed processing',async()=>{
 for(const result of [{media_id_string:'9'},{media_id_string:id,processing_info:{state:'pending'}}]){
  const p=new Publisher(definition,{},settings({}),async(u)=>{
   const cmd=new URL(u).searchParams.get('command');return cmd==='INIT'?json({media_id_string:id},202):cmd==='APPEND'?new Response(null,{status:204}):json(result,201);
  });await assert.rejects(p.upload(Buffer.from('image')),/uncertain|not confirmed/);
 }
});
