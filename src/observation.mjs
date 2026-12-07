import {Publisher} from './publish.mjs';
import {claim} from './delivery.mjs';
import {waitUntil} from './settings.mjs';

export async function notifyObservation(c,report,target,{
 now=Date.now,wait=waitUntil,claimFn=claim,makePublisher=()=>new Publisher(c)
}={}){
 if(!c.publish||report.mode!=='live'||!c.observationBeforeSeconds||!c.observationText?.trim())return {state:'skipped',reason:'disabled'};
 if(now()>=target)return {state:'skipped',reason:'target-passed'};
 const due=target-c.observationBeforeSeconds*1000;
 try{
  await wait(due);
  if(now()>=target)return {state:'skipped',reason:'target-passed'};
  const publisher=await makePublisher();
  if(!await claimFn({...c,mode:'live'},report.day,'observation',report.runId))return {state:'already-claimed'};
  if(now()>=target)return {state:'skipped',reason:'target-passed'};
  const text=c.observationText.replaceAll('{date}',report.day.replaceAll('-','/'));
  const id=await publisher.post(text);
  return {state:'posted',id};
 }catch(e){
  return {state:'review_required',...(e.bufferId?{bufferId:e.bufferId}:{}),...(e.status?{httpStatus:e.status}:{})};
 }
}
