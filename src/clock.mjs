import {createSocket} from 'node:dgram';
import {performance} from 'node:perf_hooks';

const EPOCH=2208988800, SCALE=2**32;
// The supported current era ends in 2036; unfold timestamps around the client date.
function timestamp(buf,at,near){
 const seconds=buf.readUInt32BE(at), fraction=buf.readUInt32BE(at+4)/SCALE;
 const era=Math.round((near/1000+EPOCH-seconds)/SCALE);
 return (seconds+era*SCALE-EPOCH+fraction)*1000;
}
export function requestPacket(now){
 const packet=Buffer.alloc(48);packet[0]=0x23;
 const t=now/1000+EPOCH;
 packet.writeUInt32BE(Math.floor(t)%SCALE,40);
 packet.writeUInt32BE(Math.floor((t-Math.floor(t))*SCALE),44);
 return packet;
}
export function parseNtp(packet,request,t1,t4){
 if(packet.length<48||(packet[0]>>6)===3||(packet[0]&7)!==4||packet[1]<1||packet[1]>15||!packet.subarray(24,32).equals(request.subarray(40,48))||!packet.subarray(32,40).some(Boolean)||!packet.subarray(40,48).some(Boolean))throw Error('Invalid NTP reply');
 const t2=timestamp(packet,32,t1),t3=timestamp(packet,40,t1);
 const offset=((t2-t1)+(t3-t4))/2;
 const delay=t4-t1-(t3-t2);
 const rootDelay=Math.max(0,packet.readInt32BE(4)/65536*1000);
 const dispersion=packet.readUInt32BE(8)/65536*1000;
 if(!Number.isFinite(offset)||delay< -2||t3<t2||delay>1000||dispersion>1000)throw Error('Unreliable NTP reply');
 return {offsetMs:offset,delayMs:Math.max(0,delay),uncertaintyMs:(Math.max(0,delay)+rootDelay)/2+dispersion+2};
}
export function sampleNtp(host,{timeoutMs=3500}={}){
 return new Promise((resolve,reject)=>{
  const socket=createSocket('udp4');
  let finished=false,request,t1,mono;
  const finish=(err,result)=>{
   if(finished)return;finished=true;clearTimeout(timer);
   try{socket.close();}catch{}
   if(err)reject(err);else resolve(result);
  };
  const timer=setTimeout(()=>finish(Error('NTP timeout')),timeoutMs);
  socket.once('error',e=>finish(e));
  socket.once('message',packet=>{
   try{
    const t4=Date.now(),elapsed=performance.now()-mono;
    if(Math.abs((t4-t1)-elapsed)>20)throw Error('Clock changed during NTP sample');
    finish(null,{host,...parseNtp(packet,request,t1,t4)});
   }catch(e){finish(e);}
  });
  // Connected UDP socket limits responses to the resolved server and NTP port.
  socket.connect(123,host,()=>{
   if(finished)return;
   t1=Date.now();mono=performance.now();request=requestPacket(t1);
   socket.send(request,e=>{if(e)finish(e);});
  });
 });
}
// Intersect the uncertainty intervals; reject inconsistent independent clocks.
export function consensus(samples,limit){
 const usable=samples.filter(s=>Number.isFinite(s.offsetMs)&&Number.isFinite(s.uncertaintyMs)&&s.uncertaintyMs>=0&&s.uncertaintyMs<=limit);
 if(!usable.length)return null;
 const lo=Math.max(...usable.map(s=>s.offsetMs-s.uncertaintyMs));
 const hi=Math.min(...usable.map(s=>s.offsetMs+s.uncertaintyMs));
 if(lo>hi)return null;
 return {offsetMs:(lo+hi)/2,uncertaintyMs:(hi-lo)/2};
}
export async function sampleHttps(url,{fetcher=fetch}={}){
 const t1=Date.now(),mono=performance.now();
 const response=await fetcher(url,{method:'HEAD',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(3500)});
 const elapsed=performance.now()-mono,t4=Date.now();
 const date=Date.parse(response.headers.get('date')??'');
 const age=Number(response.headers.get('age')??0);
 if(!response.ok||!Number.isFinite(date)||age!==0||elapsed>2000||Math.abs(t4-t1-elapsed)>20)throw Error('Unreliable HTTPS clock');
 // HTTP Date has only whole-second precision. Never use this as a precise VM clock.
 return {host:new URL(url).hostname,offsetMs:date+500-(t1+t4)/2,delayMs:elapsed,uncertaintyMs:500+elapsed/2};
}
export async function verifyClock(c,{sample=sampleNtp,https=sampleHttps,log=console.log}={}){
 const hosts=['time.apple.com','time.cloudflare.com','time.google.com'];
 const settled=await Promise.allSettled(hosts.map(host=>sample(host)));
 const valid=settled.filter(r=>r.status==='fulfilled').map(r=>r.value);
 const limit=c.clockMaxErrorMs??500;
 const results=valid.map(s=>({host:s.host,offsetMs:Math.round(s.offsetMs*10)/10,delayMs:Math.round(s.delayMs*10)/10,uncertaintyMs:Math.round(s.uncertaintyMs*10)/10}));
 for(const s of results)log('[clock] '+s.host+' | offset '+s.offsetMs+' ms | delay '+s.delayMs+' ms | uncertainty '+s.uncertaintyMs+' ms');
 let estimate=consensus(valid,limit),source='ntp';
 if(!estimate){
  const web=await Promise.allSettled(['https://www.google.com/generate_204','https://www.cloudflare.com/'].map(url=>https(url)));
  const coarse=web.filter(r=>r.status==='fulfilled').map(r=>r.value);
  estimate=consensus(coarse,2000);source='https';
 }
 if(!estimate){
  log('[clock] Runner time unavailable; defer scheduled search to VM if configured');
  return {state:'unverified',source:'none',maxErrorMs:limit,sources:results};
 }
 const state=source==='https'?'coarse':Math.abs(estimate.offsetMs)+estimate.uncertaintyMs<=limit?'verified':'corrected';
 log('[clock] '+state+' via '+source+' | correction '+Math.round(estimate.offsetMs)+' ms | uncertainty '+Math.round(estimate.uncertaintyMs)+' ms');
 return {state,source,...estimate,verifiedAt:new Date(Date.now()+estimate.offsetMs).toISOString(),maxErrorMs:limit,sources:results};
}
export function anchoredClock(epoch,{monotonic=()=>performance.now()}={}){
 const anchor=monotonic();
 return ()=>epoch+(monotonic()-anchor);
}
