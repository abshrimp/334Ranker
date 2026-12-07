import {localDay} from './timezone.mjs';
import {publishWinners} from './winners.mjs';
import {render} from './render.mjs';
import {Publisher,publicationReason} from './publish.mjs';
import {deliver} from './delivery.mjs';
import {saveReport,publishOnce,canPublishTop} from './report.mjs';
import {retry} from './retry.mjs';
import {csvFor} from './live-ranking.mjs';
import {isolateTest,publicationText,publicationDateAllowed} from './run-mode.mjs';

export async function finalize(report,c,{publisher=null,publishWinnerPosts=false,renderFn=render,deliverFn=deliver,claimFn,makePublisher=async()=>new Publisher(c),today=localDay(Date.now(),c.timezone),wait}={}) {
  c=isolateTest({...c},report.mode);
  if(report.mode==='test'&&report.testPublishRequested!==true)c.publish=false;
  let png,failed=false; report.publication??={winner:'disabled',top:'disabled'};
  // Start winner publication before rendering; join before the image mutation and final snapshot.
  console.log('[finalize] Preparing ranking image and eligible winner posts');
  const winnerTask=publishWinnerPosts&&c.publish&&report.paginationExhausted===true&&report.ranking.some(r=>r.rank===1)&&publicationDateAllowed(c,report,today)
    ? (async()=>{
       try{publisher=publisher??await makePublisher();return await publishWinners(c,report,publisher,{claimFn,today});}
       catch(e){report.publication.winner={...((typeof report.publication.winner==='object'&&report.publication.winner)||{}),state:'review_required',stage:e.stage??'winner-setup',reason:publicationReason(e,c),...(e.status?{httpStatus:e.status}:{}),...(e.bufferId?{bufferId:e.bufferId}:{})};console.error('[publish] Winner publication stopped: '+report.publication.winner.reason);return false;}
      })() : Promise.resolve(true);
  // An in-progress checkpoint may be rendered and saved, never published as final.
  try {
    const r=await retry(async attempt=>{
      console.log('[render] Attempt '+attempt+'/'+(c.renderAttempts??3));
      const opts={avatars:attempt===1||attempt<(c.renderAttempts??3)};
      const result=await renderFn(report,c,opts);
      report.render={state:'ready',attempt,avatars:opts.avatars};return result;
    },{attempts:c.renderAttempts??3,baseMs:c.retryBaseMs,maxDelayMs:c.retryMaxDelayMs,shouldRetry:()=>true,wait,onRetry:()=>console.warn('Render failed; retrying (last attempt without avatars)')});
    png=r.data;delete report.renderError;console.log('[render] PNG ready');
  } catch(e) {failed=true;report.renderError=e.message;report.render={state:'failed'};console.error('Render failed: '+e.message);}
  if(!await winnerTask)failed=true;
  console.log('[publish] Winner: '+(report.publication.winner?.state??report.publication.winner));
  // Winner and top have independent durable claims. A winner failure does not prevent top,
  // except when the service explicitly rejects access or rate-limits the account.
  if(png&&canPublishTop(c,report,today)) {
    try {
      publisher=publisher??await makePublisher();
      console.log('[publish] Uploading ranking image');
      const mediaId=await retry(()=>publisher.upload(png),{attempts:c.mediaAttempts??3,baseMs:c.retryBaseMs,maxDelayMs:c.retryMaxDelayMs,wait,onRetry:()=>console.warn('Temporary media upload failure; retrying before public post reservation')});
      if(!await publishOnce(c,report,'top',()=>publisher.post(publicationText(c,c.topText.replaceAll('{top}',String(c.top))),mediaId),claimFn)) failed=true;
    } catch(e) {
      failed=true;report.publication.top={state:'review_required',reason:e.message,...(e.status?{httpStatus:e.status}:{})};console.error('Top publication stopped: '+e.message);
    }
  } else if(c.publish&&report.publication.top==='disabled') {
    report.publication.top={state:'skipped',reason:!png?'render-failed':report.paginationExhausted!==true?'incomplete-search':!report.ranking.length?'no-results':!publicationDateAllowed(c,report,today)?'date-or-test-opt-in':'access-denied-or-rate-limited'};
  }
  console.log('[publish] Ranking image: '+(report.publication.top?.state??report.publication.top));
  const csv=csvFor(report);
  try {await saveReport(c,report);} catch(e){failed=true;console.error('Local report save failed: '+e.message);}
  if(c.receiver) {
    console.log('[delivery] Sending results to receiver');
    try {await deliverFn(c,report,{csv,png},report.runId);report.delivery={state:'stored'};console.log('[delivery] Stored');}
    catch(e) {failed=true;report.delivery={state:'failed',reason:e.message};console.error(e.message);}
  }else if(report.mode==='test'){failed=true;report.delivery={state:'failed',reason:'RESULT_SERVER_URL is required for test delivery'};}else report.delivery={state:'disabled'};
  console.log('[delivery] State: '+(report.delivery?.state??'not attempted'));
  report.finalizationFinishedAt=new Date().toISOString();
  try {await saveReport(c,report);}catch(e){failed=true;console.error('Final report save failed: '+e.message);}
  return {failed,png};
}
