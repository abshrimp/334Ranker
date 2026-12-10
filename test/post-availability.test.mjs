import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkPublicPost} from '../src/post-availability.mjs';
test('structured not-found is unavailable; service errors remain unknown',async()=>{
 const check=(status,body)=>checkPublicPost('123',{fetcher:async(url,opts)=>{
  assert.equal(url.href,'https://api.fxtwitter.com/2/status/123');
  assert.equal(opts.headers.Authorization,undefined);
  return {status,ok:status===200,json:async()=>body};
 }});
 assert.equal(await check(404,{code:404,status:null}),'unavailable');
 assert.equal(await check(200,{code:200,status:{id:'123'}}),'available');
 assert.equal(await check(429,{code:429}),'unknown');
 assert.equal(await check(404,{code:404,status:{id:'456'}}),'unknown');
 assert.equal(await check(503,{code:503}),'unknown');
});
