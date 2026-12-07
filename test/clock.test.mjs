import {test} from 'node:test';
import assert from 'node:assert/strict';
import {requestPacket,parseNtp,verifyClock} from '../src/clock.mjs';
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
test('clock check tolerates unavailable servers but fails closed when no source is valid or clock is off',async()=>{
 const log=()=>{};
 const sample=async host=>{if(host==='time.apple.com')return {host,offsetMs:20,delayMs:20,uncertaintyMs:12};throw Error('timeout');};
 assert.equal((await verifyClock({clockMaxErrorMs:500},{sample,log})).sources.length,1);
 await assert.rejects(verifyClock({clockMaxErrorMs:500},{sample:async host=>({host,offsetMs:490,delayMs:20,uncertaintyMs:15}),log}),/exceeds/);
 await assert.rejects(verifyClock({clockMaxErrorMs:500},{sample:async()=>{throw Error('timeout')},log}),/no valid NTP/);
});
