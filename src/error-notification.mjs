import {Publisher} from './publish.mjs';
import {claim} from './delivery.mjs';
import {publicationText,publicationDateAllowed} from './run-mode.mjs';

// A notification is a separate mutation, never a retry of the ranking post.
export async function notifyError(c,report,{today,claimFn=claim,makePublisher=()=>new Publisher(c),record=async()=>{}}={}){
 const top=report.publication?.top;
 const state=typeof top==='string'?top:top?.state;
 const finish=async value=>{await record(value);return value;};
 if(!c.publish||!publicationDateAllowed(c,report,today))return finish({state:'skipped',reason:'publication-disabled-or-date'});
 if(state==='posted')return finish({state:'skipped',reason:'image-posted'});
 if(state==='already-claimed')return finish({state:'skipped',reason:'prior-image-claim-unverified'});
 if(!c.errorText?.trim())return finish({state:'skipped',reason:'empty-error-text'});
 try{
  const publisher=await makePublisher();
  if(!await claimFn({...c,mode:report.mode,claimScope:report.claimScope},report.day,'error',report.runId))return finish({state:'already-claimed'});
  await record({state:'reserved'});
  const id=await publisher.post(publicationText(c,c.errorText.replaceAll('{date}',report.day)));
  return finish({state:'posted',id});
 }catch(e){
  // Do not publish exception messages or retry an ambiguous Buffer mutation.
  return finish({state:'review_required',...(e.bufferId?{bufferId:e.bufferId}:{}),...(e.status?{httpStatus:e.status}:{})});
 }
}
