import {randomUUID} from 'node:crypto';
import {localDay} from '../src/timezone.mjs';
import {notifyObservation} from '../src/observation.mjs';
import {searchX} from '../src/x-search.mjs';
import {searchBackend} from '../src/x-search-ssh.mjs';
import {earlySearchAt,mergeSearchRows,validEarlySnapshot} from '../src/early-search.mjs';
import {settings,liveQuery,waitUntil} from '../src/settings.mjs';
import {rankLive} from '../src/live-ranking.mjs';
import {Publisher} from '../src/publish.mjs';
import {saveReport} from '../src/report.mjs';
import {finalize} from '../src/finalize.mjs';
import {selectRun,isolateTest,publicationDateAllowed} from '../src/run-mode.mjs';

const c=settings(), args=process.argv.slice(2);
const {mode,day,target,scheduled,cutoff,replay}=selectRun(c,args);
isolateTest(c,mode,{initial:true});
const localTime=ms=>new Intl.DateTimeFormat('en-GB',{timeZone:c.timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'}).format(ms);
console.log('[run] Mode: '+mode+' | Date: '+day+' | Zone: '+c.timezone);
console.log('[run] Window: '+localTime(target)+' through '+localTime(cutoff));
console.log('[run] Search: '+(replay?'immediate replay':localTime(scheduled))+' | Publication requested: '+(c.publish?'yes':'no'));
const runId=process.env.GITHUB_RUN_ID?`${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT||'1'}`:randomUUID();
const claimScope=process.env.GITHUB_RUN_ID?`github-${process.env.GITHUB_RUN_ID}`:`local-${runId}`;
const runFields={runId,mode,...(mode==='test'?{claimScope,testPublishRequested:c.testPublish}: {})};
let report,publisher,observation,failed=false;
const publication={winner:'disabled',top:'disabled'};
async function finishObservation(){
 if(!observation)return;
 const result=await observation;observation=null;
 publication.observation=result;
 console.log('[observation] '+result.state+(result.reason?' ('+result.reason+')':''));
}
try {
  let publishProblem=c.publish&&(!c.receiver||!c.token)?'missing durable claim server':c.publish&&!publicationDateAllowed(c,{day,mode,testPublishRequested:c.testPublish},localDay(Date.now(),c.timezone))?'not current target-zone day':null;
  if(publishProblem){c.publish=false;failed=true;console.warn('Publication disabled: '+publishProblem);}
  report={...rankLive(day,[],target,cutoff,c),pages:0,paginationExhausted:false,stopReason:'preparing',scheduledAt:new Date(scheduled).toISOString(),...runFields,publication,...(publishProblem?{publicationError:publishProblem}:{})};
  const metadata={operation:'SearchTimeline',source:'x-search'};
  report.metadata=metadata;
  await saveReport(c,report);
  if(c.publish){
    try{
      publisher=new Publisher(c);
    }catch(e){
      publishProblem=e.message;c.publish=false;failed=true;
      console.warn('Publication disabled: '+publishProblem);
    }
  }
  if(!replay&&c.publish&&mode==='live'&&c.observationBeforeSeconds>0){
    observation=notifyObservation(c,{day,mode,runId},target).catch(()=>({state:'review_required'}));
  }
  const earlyAt=earlySearchAt(c,{target,scheduled,replay});
  const prepareAt=(earlyAt??scheduled)-c.prepareBeforeSeconds*1000;
  if(!replay&&Date.now()<prepareAt){
    console.log('[wait] Browser preparation: '+localTime(prepareAt));
    await waitUntil(prepareAt);
  }
  let searchStarted=null;
  const preparationStarted=Date.now();
  const makeReport=result=>({...rankLive(day,result.rows,target,cutoff,c),pages:result.pages,paginationExhausted:result.exhausted,stopReason:result.reason??null,metadata,...(result.diagnostic?{searchDiagnostic:result.diagnostic}:{}),preparationStartedAt:new Date(preparationStarted).toISOString(),...(searchStarted!==null?{searchStartedAt:new Date(searchStarted).toISOString()}:{}),scheduledAt:new Date(scheduled).toISOString(),...runFields,publication,...(publishProblem?{publicationError:publishProblem}:{})});
  report=makeReport({rows:[],pages:0,exhausted:false,reason:'preparing-browser'});
  await saveReport(c,report);
  console.log('[search] Preparing x-search | max scrolls: '+c.maxScroll+' | wait: '+c.scrollWaitMs+' ms | attempts: '+c.readAttempts);
  const backend=searchBackend();
  const headedTest=backend==='local'&&mode==='test'&&process.env.GITHUB_ACTIONS==='true';
  const screenshotDir=headedTest?process.env.X_SEARCH_SCREENSHOT_DIR:null;
  metadata.backend=backend;
  console.log('[search] Backend: '+backend+' | Browser mode: '+(backend==='ssh'?'VM-managed':headedTest?'headed':'headless')+' | Local screenshots: '+(screenshotDir?'enabled':'disabled'));
  let earlyRows=[];
  if(earlyAt!==null){
    metadata.early={scheduledAt:new Date(earlyAt).toISOString(),state:'collecting'};
    await saveReport(c,report);
    console.log('[early] Snapshot scheduled: '+localTime(earlyAt)+' | first response only');
    const early=await searchX(liveQuery(target,c),{...c,maxScroll:0,readAttempts:1},{headless:!headedTest,startAtMs:earlyAt,onStatus:async(message,status)=>{
      console.log('[early] '+message);
      if(status.code==='page-open')metadata.early.startedAt=new Date(status.startedAtMs??Date.now()).toISOString();
    },onPage:async p=>{
      if(p.pages>0){
        report=makeReport({rows:mergeSearchRows(p.rows,[]),pages:0,exhausted:false,reason:'early-search-in-progress'});
        await saveReport(c,report);
      }
    }});
    metadata.early={...metadata.early,state:validEarlySnapshot(early)?'captured':'failed',pages:early.pages,rows:early.rows.length,...(early.diagnostic?{diagnostic:early.diagnostic}:{})};
    if(!validEarlySnapshot(early)){
      report=makeReport({rows:mergeSearchRows(early.rows,[]),pages:0,exhausted:false,reason:'early-search-failed',diagnostic:early.diagnostic});
      await saveReport(c,report);
      throw Error('Early search failed; stopping without a further search');
    }
    earlyRows=early.rows;
    report=makeReport({rows:mergeSearchRows(earlyRows,[]),pages:0,exhausted:false,reason:'awaiting-final-search'});
    await saveReport(c,report);
    console.log('[early] Captured: '+earlyRows.length+' | preparing final search');
  }else{
    metadata.early={state:'skipped',reason:replay?'replay':!c.earlySearchWaitMs?'disabled':c.earlySearchWaitMs>=scheduled-target?'not-before-final':'late-start'};
  }
  const withEarly=result=>earlyAt===null?result:{...result,rows:mergeSearchRows(earlyRows,result.rows)};
  const result=await searchX(liveQuery(target,c),c,{headless:!headedTest,screenshotDir,startAtMs:replay?null:scheduled,onStatus:async(message,status)=>{
    console.log('[search] '+message);
    if(status.code==='browser-ready')console.log('[search] Preparation finished at '+localTime(Date.now()));
    if(status.code==='page-open'){
      const started=status.startedAtMs??Date.now();
      if(searchStarted===null)searchStarted=started;
      console.log('[search] Search navigation: '+localTime(started)+(replay?'':' | Schedule offset: '+(started-scheduled)+' ms'));
      report=makeReport(withEarly({rows:[],pages:0,exhausted:false,reason:'search-not-finished'}));await saveReport(c,report);
    }
  },onPage:async p=>{
    report=makeReport(withEarly(p.pages===0?{...p,reason:searchStarted===null?'preparing-browser':'search-not-finished'}:p));await saveReport(c,report);
    if(p.pages>0)console.log('[search] Responses: '+p.pages+' | Collected: '+p.rows.length+' | Eligible: '+report.validPosts+' | Participants: '+report.participants);
  }});
  const combined=withEarly(result);
  if(earlyAt!==null)metadata.early.earlyOnlyRows=combined.rows.filter(row=>row.earlyOnly).length;
  report=makeReport(combined);
  await saveReport(c,report);
  if(!result.exhausted){failed=true;console.warn('Incomplete search; publication suppressed; reason: '+(result.reason??'unknown')+'; pages: '+result.pages+(result.diagnostic?'; diagnostic: '+JSON.stringify(result.diagnostic):''));}
  if(observation){await finishObservation();await saveReport(c,report);}
  console.log('[search] '+(result.exhausted?'Finished':'Incomplete')+' | Responses: '+result.pages+' | Collected: '+result.rows.length+' | Duration: '+(searchStarted===null?'not started':((Date.now()-searchStarted)/1000).toFixed(1)+' s'));
  console.log('[ranking] Valid posts: '+report.validPosts+' | Participants: '+report.participants+' | Winners: '+report.ranking.filter(r=>r.rank===1).length);
}catch(e){failed=true;console.error('Collection stopped: '+e.message);if(report){report.collectionError=e.message;if(!report.paginationExhausted)report.stopReason='collection-failed';try{await saveReport(c,report)}catch{console.error('Could not save failure report')}}}
if(observation){await finishObservation();if(report){try{await saveReport(c,report)}catch{failed=true;}}}
if(report){try{if((await finalize(report,c,{publisher,publishWinnerPosts:true})).failed)failed=true;}catch(e){failed=true;console.error('Finalization stopped: '+e.message);}}
console.log('[run] '+(failed?'FAILED':'FINISHED'));
if(failed)process.exitCode=1;
