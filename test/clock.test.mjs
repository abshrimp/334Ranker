import {test} from 'node:test';
import assert from 'node:assert/strict';
import {requestPacket,parseNtp,verifyClock,anchoredClock} from '../src/clock.mjs';
const t=Date.parse('2026-12-08T00:00:00Z');
test('NTP offset and round trip use four timestamps and verify originate field',()=>{
 const req=requestPacket(t),reply=Buffer.alloc(48);
 reply[0]=0x24;reply[1]=2;req.copy(reply,24,40,48);
 requestPacket(t+110).copy(reply,32,40,48);
 requestPacket(t+120).copy(reply,40,40,48);
 const s=parseNtp(reply,req,t,t+30);
 assert.ok(Math.abs(s.offsetMs-100)<0.01);assert.ok(Math.abs(s.delayMs-20)<0.01);
 reply[24]^=1;assert.throws(()=>parseNtp(reply,req,t,t+30),/Invalid NTP/);
});
test('clock corrects a large offset instead of stopping',async()=>{
 const log=()=>{};
 const sample=async host=>({host,offsetMs:3000,delayMs:20,uncertaintyMs:15});
 const result=await verifyClock({clockMaxErrorMs:500},{sample,log});
 assert.equal(result.state,'corrected');assert.equal(result.offsetMs,3000);
});
test('runner falls back to HTTPS then defers to VM if unavailable',async()=>{
 const log=()=>{},sample=async()=>{throw Error('timeout');};
 const result=await verifyClock({clockMaxErrorMs:500},{sample,https:async host=>({host,offsetMs:3000,delayMs:50,uncertaintyMs:525}),log});
 assert.equal(result.state,'coarse');assert.equal(result.offsetMs,3000);
 const failed=await verifyClock({clockMaxErrorMs:500},{sample,https:sample,log});
 assert.equal(failed.state,'unverified');
});
test('corrected clock advances using monotonic time',()=>{
 let mono=100;
 const now=anchoredClock(10000,{monotonic:()=>mono});
 mono=350;
 assert.equal(now(),10250);
});

test('disagreeing NTP clocks are not used for correction',async()=>{
 const log=()=>{};
 const result=await verifyClock({clockMaxErrorMs:500},{sample:async host=>({host,offsetMs:host==='time.apple.com'?10000:0,delayMs:20,uncertaintyMs:15}),https:async()=>{throw Error('unavailable');},log});
 assert.equal(result.state,'unverified');
});
