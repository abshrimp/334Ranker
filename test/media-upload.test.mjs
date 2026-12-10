import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Publisher} from '../src/publish.mjs';
const c={bufferKey:'mock-key',bufferOrg:'org',bufferChannel:'channel',timeoutMs:1000};
const png=Buffer.from([137,80,78,71,13,10,26,10,255,0]);
const id='2129624658085658624';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const channels={data:{channels:[{id:'channel',service:'twitter',isDisconnected:false,isLocked:false}]}};
const sent={id:'buffer-post',status:'sent',externalLink:'https://x.com/example/status/'+id};
test('Buffer uploads PNG bytes directly and attaches asset to immediate image post, waits for X delivery',async()=>{
 const calls=[],p=new Publisher(c,async(u,o)=>{
  assert.equal(o.headers.Authorization,'Bearer mock-key');assert.equal(o.headers.Cookie,undefined);assert.equal(o.redirect,'error');
  if(u==='https://uploads.buffer.com/uploads'){
   calls.push('upload');assert.equal(o.headers['Tus-Resumable'],'1.0.0');
   assert.equal(o.headers['Upload-Length'],String(png.length));assert.equal(o.headers['Upload-Metadata'],'filename cmFua2luZy5wbmc=,organizationId b3Jn');assert.deepEqual(o.body,png);
   return json({id:'asset',type:'image',status:'ready'},201);
  }
  assert.equal(u,'https://api.buffer.com');const {query,variables}=JSON.parse(o.body);
  if(query.includes('query Channels')){calls.push('channel');return json(channels);}
  if(query.includes('mutation CreatePost')){calls.push('create');assert.deepEqual(variables.input,{text:'top',channelId:'channel',schedulingType:'automatic',mode:'shareNow',assets:[{image:{id:'asset'}}],needsApproval:false});return json({data:{createPost:{post:{id:'buffer-post',status:'sending'}}}});}
  calls.push('poll');assert.equal(variables.id,'buffer-post');return json({data:{post:sent}});
 },async()=>{});
 assert.equal(await p.post('top',await p.upload(png)),id);assert.deepEqual(calls,['channel','upload','create','poll']);
});
test('winner text post sends no assets',async()=>{
 const p=new Publisher(c,async(_,o)=>{const {query,variables}=JSON.parse(o.body);if(query.includes('query Channels'))return json(channels);assert.deepEqual(variables.input.assets,[]);return json({data:{createPost:{post:sent}}});});
 assert.equal(await p.post('winner'),id);
});
test('uncertain publication does not replay create and exposes Buffer ID',async()=>{
 let creates=0,polls=0;const p=new Publisher(c,async(_,o)=>{
 const {query}=JSON.parse(o.body);if(query.includes('query Channels'))return json(channels);
 if(query.includes('mutation CreatePost')){creates++;return json({data:{createPost:{post:{id:'buffer-post',status:'sending'}}}});}
 polls++;return json({data:{post:{id:'buffer-post',status:'sending'}}});
 },async()=>{});
 await assert.rejects(p.post('test'),e=>e.bufferId==='buffer-post'&&/not confirmed/.test(e.message));assert.equal(creates,1);assert.equal(polls,5);
});
test('missing credentials and wrong channel fail closed',async()=>{
 assert.throws(()=>new Publisher({}),/Missing BUFFER/);
 let requests=0;const p=new Publisher(c,async()=>{requests++;return json({data:{channels:[{id:'channel',service:'instagram'}]}});});
 await assert.rejects(p.post('test'),e=>e.status===403);assert.equal(requests,1);
});
for(const status of [401,403,429,503])test('Buffer upload HTTP '+status+' stops upload',async()=>{
 const p=new Publisher(c,async(u)=>u==='https://api.buffer.com'?json(channels):new Response('',{status}));
 await assert.rejects(p.upload(png),e=>e.status===status);
});
test('GraphQL mutation error is not a successful publication',async()=>{
 const p=new Publisher(c,async(_,o)=>JSON.parse(o.body).query.includes('query Channels')?json(channels):json({data:{createPost:{message:'rejected'}}}));
 await assert.rejects(p.post('test'),/did not confirm/);
});

test('winner quotes use distinct post URLs in plain text without Twitter metadata or media',async()=>{
 const inputs=[];
 const p=new Publisher(c,async(_,o)=>{const {query,variables}=JSON.parse(o.body);if(query.includes('query Channels'))return json(channels);
  inputs.push(variables.input);
  return json({data:{createPost:{post:sent}}});
 });
 assert.equal(await p.quote('winner','12345','alice'),id);
 assert.equal(await p.quote('winner','67890','bob'),id);
 assert.equal(await p.quote('winner','23456',null),id);
 assert.equal(await p.quote('winner','34567','invalid/path'),id);
 await assert.rejects(p.quote('winner','invalid','alice'),/Invalid quoted post ID/);
 const input=text=>({text,channelId:'channel',schedulingType:'automatic',mode:'shareNow',assets:[],needsApproval:false});
 assert.deepEqual(inputs,[
  input('winner\nhttps://x.com/alice/status/12345'),
  input('winner\nhttps://x.com/bob/status/67890'),
  input('winner\nhttps://x.com/i/web/status/23456'),
  input('winner\nhttps://x.com/i/web/status/34567')
 ]);
});

test('quote reports sanitized mutation error and does not replay creation',async()=>{
 let creates=0;
 const p=new Publisher(c,async(_,o)=>{
  const {query}=JSON.parse(o.body);if(query.includes('query Channels'))return json(channels);
  creates++;return json({data:{createPost:{message:'Quote unavailable; key=mock-key'}}});
 },async()=>{});
 await assert.rejects(p.quote('winner','12345'),e=>e.stage==='create-post'&&e.message.includes('Quote unavailable')&&!e.message.includes('mock-key'));
 assert.equal(creates,1);
});
test('read-only channel and delivery checks retry transient failures without recreating a post',async()=>{
 let checks=0,creates=0,polls=0;
 const p=new Publisher(c,async(_,o)=>{
  const {query}=JSON.parse(o.body);
  if(query.includes('query Channels'))return ++checks===1?new Response('',{status:503}):json(channels);
  if(query.includes('mutation CreatePost')){creates++;return json({data:{createPost:{post:{id:'buffer-post',status:'sending'}}}});}
  if(++polls===1)throw new TypeError('temporary network failure');
  return json({data:{post:sent}});
 },async()=>{});
 assert.equal(await p.quote('winner','12345'),id);assert.equal(checks,2);assert.equal(creates,1);assert.equal(polls,2);
});
for(const status of [401,403,429,503])test('ambiguous mutation HTTP '+status+' is never replayed',async()=>{
 let creates=0;
 const p=new Publisher(c,async(_,o)=>JSON.parse(o.body).query.includes('query Channels')?json(channels):(creates++,new Response('',{status})),async()=>{});
 await assert.rejects(p.quote('winner','12345'),e=>e.stage==='create-post'&&e.status===status);assert.equal(creates,1);
});
test('GraphQL mutation error details are retained without retry',async()=>{
 let creates=0;
 const p=new Publisher(c,async(_,o)=>JSON.parse(o.body).query.includes('query Channels')?json(channels):(creates++,json({errors:[{message:'Quote link rejected',extensions:{code:'BAD_USER_INPUT'}}]})),async()=>{});
 await assert.rejects(p.quote('winner','12345'),e=>e.stage==='create-post'&&e.message.includes('Quote link rejected'));assert.equal(creates,1);
});
