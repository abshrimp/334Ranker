import {prepareTransactionId} from './src/transaction.mjs';
import {randomUUID} from 'node:crypto';
import {jstDay} from './src/collector.mjs';
import {SearchClient} from './src/search.mjs';
import {credentialsFor,authHeaders} from './src/auth.mjs';
import {discoverBrowserDefinition,compareHarDefinition} from './src/definitions.mjs';
import {settings,liveQuery,waitUntil} from './src/settings.mjs';
import {rankLive} from './src/live-ranking.mjs';
import {Publisher} from './src/publish.mjs';
import {saveReport,publishOnce} from './src/report.mjs';
import {finalize} from './src/finalize.mjs';
import {selectRun,isolateTest,publicationText,publicationDateAllowed} from './src/run-mode.mjs';

const c=settings(), args=process.argv.slice(2);
const {mode,day,target,scheduled,replay}=selectRun(c,args);
isolateTest(c,mode,{initial:true});
console.log(`Run mode: ${mode}; target JST date: ${day}${replay?' (no scheduled wait)':''}`);
const collectOnly=args.includes('--collect-only');
const runId=process.env.GITHUB_RUN_ID?`${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT||'1'}`:randomUUID();
const claimScope=process.env.GITHUB_RUN_ID?`github-${process.env.GITHUB_RUN_ID}`:`local-${runId}`;
const runFields={runId,mode,...(mode==='test'?{claimScope,testPublishRequested:c.testPublish}: {})};
let report,publisher,failed=false;
try {
  let publishProblem=c.publish&&(!c.receiver||!c.token)?'missing durable claim server':c.publish&&!publicationDateAllowed(c,{day,mode,testPublishRequested:c.testPublish},jstDay())?'not current JST day':null;
  if(publishProblem){c.publish=false;failed=true;console.warn('Publication disabled: '+publishProblem);}
  report={...rankLive(day,[],target,scheduled,c),pages:0,paginationExhausted:false,stopReason:'preparing',scheduledAt:new Date(scheduled).toISOString(),...runFields,publication:{winner:'disabled',top:'disabled'},...(publishProblem?{publicationError:publishProblem}:{})};
  await saveReport(c,report);
  const historical=replay;
  if(!historical) await waitUntil(scheduled-c.prepareBeforeMs);
  const {definition,postDefinition,postError,source,fallbackOperations}=await discoverBrowserDefinition(fetch,c.publish,c);
  console.log(`Metadata bundle: ${source.split('/').at(-1)}; HAR fallback: ${fallbackOperations.join(', ')||'none'}`);
  const metadataComparison=[definition,postDefinition].filter(Boolean).map(d=>compareHarDefinition(d,fallbackOperations.includes(d.operation)));
  for(const comparison of metadataComparison)console.log('Query ID comparison: '+JSON.stringify(comparison));
  report.metadataComparison=metadataComparison;
  await saveReport(c,report);
  await prepareTransactionId();
 console.log('Transaction generator initialized');
 const client=new SearchClient(definition,credentialsFor('search'));
  if(c.publish){
    try{
      if(!postDefinition)throw Error(postError||'Missing post definition');
      publisher=new Publisher(postDefinition,authHeaders(credentialsFor('post')),c);
    }catch(e){
      publishProblem=e.message;c.publish=false;failed=true;
      console.warn('Publication disabled: '+publishProblem);
    }
  }
  if(!historical&&Date.now()>scheduled)console.warn(`Search preparation finished ${Date.now()-scheduled} ms after planned time`);
  if(!historical)await waitUntil(scheduled);
  const searchStarted=Date.now();
  const cutoff=historical?scheduled:searchStarted;
  const publication={winner:c.publish&&!publisher?{state:'review_required',reason:postError}:'disabled',top:'disabled'};
  const makeReport=result=>({...rankLive(day,result.rows,target,cutoff,c),pages:result.pages,paginationExhausted:result.exhausted,stopReason:result.reason??null,metadataComparison,...(result.diagnostic?{searchDiagnostic:result.diagnostic}:{}),searchStartedAt:new Date(searchStarted).toISOString(),scheduledAt:new Date(scheduled).toISOString(),...runFields,publication,...(publishProblem?{publicationError:publishProblem}:{})});
  report=makeReport({rows:[],pages:0,exhausted:false,reason:'search-not-finished'});
  await saveReport(c,report);
  const result=await client.search(day,c.maxPages,{readAttempts:c.readAttempts,retryBaseMs:c.retryBaseMs,retryMaxDelayMs:c.retryMaxDelayMs,onPage:async p=>{report=makeReport(p);await saveReport(c,report);},query:liveQuery(target,c)+(historical?` until_time:${Math.ceil((cutoff+1)/1000)}`:''),count:c.count,timeoutMs:c.timeoutMs,keepPartial:true});
  report=makeReport(result);
  await saveReport(c,report);
  if(!result.exhausted){failed=true;console.warn('Incomplete pagination; publication suppressed; reason: '+(result.reason??'unknown')+'; pages: '+result.pages+(result.diagnostic?'; diagnostic: '+JSON.stringify(result.diagnostic):''));}
  if(publisher&&result.exhausted&&report.ranking.length){
    const winner=report.ranking[0];
    if(!await publishOnce(c,report,'winner',()=>publisher.post(publicationText(c,`${c.winnerText}\nhttps://x.com/i/web/status/${winner.id}`))))failed=true;
  }
  console.log(`${day}: ${report.participants} participants; ${result.pages} pages`);
}catch(e){failed=true;console.error('Collection stopped: '+e.message);if(report){report.collectionError=e.message;if(!report.paginationExhausted)report.stopReason='collection-failed';try{await saveReport(c,report)}catch{console.error('Could not save failure report')}}}
if(report&&!collectOnly){try{if((await finalize(report,c,{publisher})).failed)failed=true;}catch(e){failed=true;console.error('Finalization stopped: '+e.message);}}
if(failed)process.exitCode=1;
