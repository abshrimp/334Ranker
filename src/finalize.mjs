import {jstDay} from './collector.mjs';
import {render} from './render.mjs';
import {discoverDefinition} from './definitions.mjs';
import {SearchClient} from './search.mjs';
import {Publisher} from './publish.mjs';
import {deliver} from './delivery.mjs';
import {saveReport,publishOnce,canPublishTop} from './report.mjs';
import {retry} from './retry.mjs';
import {csvFor} from './live-ranking.mjs';
import {isolateTest,publicationText,publicationDateAllowed} from './run-mode.mjs';

export async function finalize(report,c,{publisher=null,renderFn=render,deliverFn=deliver,claimFn,makePublisher=async()=>{
  const {definition,postDefinition,postError}=await discoverDefinition(fetch,true,c);
  if(!postDefinition)throw Error(postError||'Missing post definition');
  const client=new SearchClient(definition,{bearer:process.env.X_WEB_BEARER,authToken:process.env.X_AUTH_TOKEN,csrfToken:process.env.X_CSRF_TOKEN});
  return new Publisher(postDefinition,client.headers,c);
},today=jstDay(),wait}={}) {
  c=isolateTest({...c},report.mode);
  if(report.mode==='test'&&report.testPublishRequested!==true)c.publish=false;
  let png,failed=false; report.publication??={winner:'disabled',top:'disabled'};
  // An in-progress checkpoint may be rendered and saved, never published as final.
  try {
    const r=await retry(async attempt=>{
      const opts={avatars:attempt===1||attempt<(c.renderAttempts??3)};
      const result=await renderFn(report,c,opts);
      report.render={state:'ready',attempt,avatars:opts.avatars};return result;
    },{attempts:c.renderAttempts??3,baseMs:c.retryBaseMs,maxDelayMs:c.retryMaxDelayMs,shouldRetry:()=>true,wait,onRetry:()=>console.warn('Render failed; retrying (last attempt without avatars)')});
    png=r.data;delete report.renderError;console.log(`PNG ready: ${r.png}`);
  } catch(e) {failed=true;report.renderError=e.message;report.render={state:'failed'};console.error('Render failed: '+e.message);}
  // Winner and top have independent durable claims. A winner failure does not prevent top,
  // except when the service explicitly rejects access or rate-limits the account.
  if(png&&canPublishTop(c,report,today)) {
    try {
      publisher=publisher??await makePublisher();
      const mediaId=await retry(()=>publisher.upload(png),{attempts:c.mediaAttempts??3,baseMs:c.retryBaseMs,maxDelayMs:c.retryMaxDelayMs,wait,onRetry:()=>console.warn('Temporary media upload failure; retrying before public post reservation')});
      if(!await publishOnce(c,report,'top',()=>publisher.post(publicationText(c,c.topText.replaceAll('{top}',String(c.top))),mediaId),claimFn)) failed=true;
    } catch(e) {
      failed=true;report.publication.top={state:'review_required',reason:e.message,...(e.status?{httpStatus:e.status}:{})};console.error('Top publication stopped: '+e.message);
    }
  } else if(c.publish&&report.publication.top==='disabled') {
    report.publication.top={state:'skipped',reason:!png?'render-failed':report.paginationExhausted!==true?'incomplete-search':!report.ranking.length?'no-results':!publicationDateAllowed(c,report,today)?'date-or-test-opt-in':'access-denied-or-rate-limited'};
  }
  const csv=csvFor(report);
  try {await saveReport(c,report);} catch(e){failed=true;console.error('Local report save failed: '+e.message);}
  if(c.receiver) {
    try {await deliverFn(c,report,{csv,png},report.runId);report.delivery={state:'stored'};console.log('Result server delivery successful');}
    catch(e) {failed=true;report.delivery={state:'failed',reason:e.message};console.error(e.message);}
  }else if(report.mode==='test'){failed=true;report.delivery={state:'failed',reason:'RESULT_SERVER_URL is required for test delivery'};}else report.delivery={state:'disabled'};
  report.finalizationFinishedAt=new Date().toISOString();
  try {await saveReport(c,report);}catch(e){failed=true;console.error('Final report save failed: '+e.message);}
  return {failed,png};
}
