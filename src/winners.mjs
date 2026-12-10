import {claim} from './delivery.mjs';
import {publicationReason} from './publish.mjs';
import {saveReport} from './report.mjs';
import {publicationText,publicationDateAllowed} from './run-mode.mjs';
import {localDay} from './timezone.mjs';
import {checkPublicPost} from './post-availability.mjs';

const blocked=status=>[401,403,429].includes(status);
export async function publishWinners(c,report,publisher,{claimFn=claim,today=localDay(Date.now(),c.timezone),save=saveReport,checkPost=checkPublicPost}={}){
 if(!c.publish||!publicationDateAllowed(c,report,today)||report.paginationExhausted!==true||!report.ranking.some(r=>r.rank===1))return true;
 report.publication??={winner:'disabled',top:'disabled'};
 if(report.publication.winner!==undefined&&report.publication.winner!=='disabled')return true;
 // Every ranked first-place post is eligible, regardless of collection source.
 const winners=report.ranking.filter(r=>r.rank===1);
 const batch={state:'reserved',items:winners.map(r=>({userId:r.userId,sourcePostId:r.id,state:'pending'}))};
 report.publication.winner=batch;
 await save(c,report);
 // One write at a time on the same channel; image rendering is independent.
 for(const item of batch.items){
  if(blocked(batch.httpStatus)){item.state='skipped';item.reason='access-denied-or-rate-limited';continue;}
  let stage='validate-winner';
  try{
   if(typeof item.userId!=='string'||!/^\d{1,30}$/.test(item.userId)||typeof item.sourcePostId!=='string'||!/^\d{1,30}$/.test(item.sourcePostId))throw Error('Invalid winner identifier');
   // Early-only results may have disappeared before the final search. Keep the rank,
   // but avoid claiming or quoting when the public lookup explicitly reports not found.
   if(winners.find(r=>r.id===item.sourcePostId)?.earlyOnly){
    let availability='unknown';
    try{availability=await checkPost(item.sourcePostId,{timeoutMs:c.avatarTimeoutMs??5000});}catch{}
    item.availability=availability;
    if(availability==='unavailable'){item.state='skipped';item.reason='source-unavailable';await save(c,report);continue;}
   }
   stage='claim';
   if(!await claimFn({...c,mode:report.mode??'live',claimScope:report.claimScope},report.day,'winner-'+item.userId,report.runId)){
    item.state='already-claimed';await save(c,report);continue;
   }
   stage='save-reservation';
   item.state='reserved';await save(c,report);
   stage='quote';
   item.id=await publisher.quote(publicationText(c,c.winnerText),item.sourcePostId);
   item.state='posted';
  }catch(err){
   item.state='review_required';
   item.stage=err.stage??stage;
   item.reason=publicationReason(err,c);
   console.error('[publish] Winner '+item.sourcePostId+' '+item.stage+': '+item.reason);
   if(err.status){item.httpStatus=err.status;if(blocked(err.status))batch.httpStatus=err.status;}
   if(err.bufferId)item.bufferId=err.bufferId;
  }
  await save(c,report);
 }
 const allPosted=batch.items.every(i=>i.state==='posted');
 const unavailable=i=>i.state==='skipped'&&i.reason==='source-unavailable';
 const resolved=batch.items.every(i=>i.state==='posted'||unavailable(i));
 batch.state=allPosted?'posted':batch.items.every(unavailable)?'skipped':resolved?'partial':batch.items.every(i=>i.state==='already-claimed')?'already-claimed':'review_required';
 if(batch.items.every(unavailable))batch.reason='source-unavailable';
 if(batch.items.length===1&&allPosted)batch.id=batch.items[0].id;
 await save(c,report);
 return resolved;
}
