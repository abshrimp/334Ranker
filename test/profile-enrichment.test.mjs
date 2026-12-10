import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fetchPublicProfile,enrichOfficialProfiles} from '../src/profile-enrichment.mjs';
const avatar='https://pbs.twimg.com/profile_images/123/a.jpg';
const profile={username:'example',displayName:'Example',avatar};
const official=(id,userId)=>({id,userId,text:'334',source:'official',earlyOnly:true,username:null,displayName:null,avatar:null});
test('public profile lookup by user ID without credentials',async()=>{
 const actual=await fetchPublicProfile('123',{fetcher:async(url,options)=>{
  assert.equal(url.href,'https://api.fxtwitter.com/2/profile/id:123');
  assert.equal(options.headers.Authorization,undefined);
  assert.equal(options.redirect,'error');
  return {ok:true,json:async()=>({code:200,user:{id:'123',screen_name:'example',name:'Example',avatar_url:avatar}})};
 }});
 assert.deepEqual(actual,profile);
});
test('reject mismatched IDs, protected profiles, and failed requests',async()=>{
 for(const user of [{id:'456'},{id:'123',protected:true}]){
  assert.equal(await fetchPublicProfile('123',{fetcher:async()=>({ok:true,json:async()=>({code:200,user})})}),null);
 }
 assert.equal(await fetchPublicProfile('123',{fetcher:async()=>({ok:false,status:429})}),null);
});
test('reuse VM metadata, deduplicate requests by user, keep original post fields',async()=>{
 const rows=[official('1','123'),official('2','123'),official('3','456'),official('4','456'),{id:'5',userId:'123',...profile}];
 const calls=[];
 const result=await enrichOfficialProfiles(rows,{},{lookup:async id=>{calls.push(id);return profile;}});
 assert.deepEqual(calls,['456']);
 assert.deepEqual(result.rows[0],{...rows[0],...profile});
 assert.deepEqual(result.rows[3],{...rows[3],...profile});
 assert.deepEqual(result.rows[4],rows[4]);
 assert.deepEqual(result.summary,{users:2,reused:1,requested:1,completed:2,incomplete:0});
});
test('failed enrichment is nonfatal and preserves available profile fields',async()=>{
 const rows=[{...official('1','123'),username:'existing'},{id:'2',userId:'456',username:null}];
 const result=await enrichOfficialProfiles(rows,{},{lookup:async()=>{throw Error('unavailable')}});
 assert.deepEqual(result.rows,rows);
 assert.equal(result.summary.incomplete,1);
});
test('partial profile only fills missing fields and rejects external avatar',async()=>{
 const row={...official('1','123'),username:'existing'};
 const result=await enrichOfficialProfiles([row],{},{lookup:async()=>({username:'changed',displayName:'Name',avatar:'https://example.org/a.png'})});
 assert.deepEqual(result.rows[0],{...row,displayName:'Name'});
});
