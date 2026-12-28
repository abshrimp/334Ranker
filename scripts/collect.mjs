import {randomUUID} from 'node:crypto';
import {verifyClock,anchoredClock} from '../src/clock.mjs';
import {localDay} from '../src/timezone.mjs';
import {notifyObservation} from '../src/observation.mjs';
import {searchX} from '../src/x-search.mjs';
import {searchWithFallback,androidFallback} from '../src/search-fallback.mjs';
import {searchBackend} from '../src/x-search-ssh.mjs';
import {earlySearchAt,browserPreparationAt,mergeSearchRows} from '../src/early-search.mjs';
import {settings,liveQuery,waitUntil} from '../src/settings.mjs';
import {rankLive,rankingReady,reuseFirstSecond} from '../src/live-ranking.mjs';
import {checkEarlyOfficial,applyOfficialSupplement,recoverOfficial,warnOfficialFallback} from '../src/official-search.mjs';
import {enrichOfficialProfiles} from '../src/profile-enrichment.mjs';
import {Publisher} from '../src/publish.mjs';
import {saveReport} from '../src/report.mjs';
import {finalize} from '../src/finalize.mjs';
import {selectRun,isolateTest,publicationDateAllowed} from '../src/run-mode.mjs';

const c=settings(), args=process.argv.slice(2);
const backend=searchBackend();
const isTest=args.includes('--test')||process.env.RUN_MODE==='test';
let calibration=isTest?{state:'skipped'}:await verifyClock(c);
let now=Number.isFinite(calibration.offsetMs)?anchoredClock(Date.now()+calibration.offsetMs):Date.now;
const {mode,day,target,scheduled,cutoff,replay}=selectRun(c,args,process.env,now());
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
  let publishProblem=c.publish&&(!c.receiver||!c.token)?'missing durable claim server':c.publish&&(replay||Number.isFinite(calibration.offsetMs))&&!publicationDateAllowed(c,{day,mode,testPublishRequested:c.testPublish},localDay(now(),c.timezone))?'not current target-zone day':null;
  if(publishProblem){c.publish=false;failed=true;console.warn('Publication disabled: '+publishProblem);}
  report={...rankLive(day,[],target,cutoff,c),pages:0,paginationExhausted:false,stopReason:'preparing',scheduledAt:new Date(scheduled).toISOString(),...runFields,publication,...(publishProblem?{publicationError:publishProblem}:{})};
  const metadata={operation:'SearchTimeline',source:'x-search'};
  report.metadata=metadata;
  await saveReport(c,report);
  metadata.clock={initial:calibration};
  if(!replay&&backend!=='ssh'&&calibration.source!=='ntp')throw Error('Local scheduled search requires a precise NTP clock');
  if(c.publish){
    try{
      publisher=new Publisher(c);
    }catch(e){
      publishProblem=e.message;c.publish=false;failed=true;
      console.warn('Publication disabled: '+publishProblem);
    }
  }
  const runnerClockKnown=Number.isFinite(calibration.offsetMs);
  const correctedWait=t=>waitUntil(t,{now:()=>now()});
  if(!replay&&c.publish&&mode==='live'&&c.observationBeforeSeconds>0&&runnerClockKnown){
    observation=notifyObservation(c,{day,mode,runId},target,{now:()=>now(),wait:correctedWait}).catch(()=>({state:'review_required'}));
  }
  const earlyAt=backend==='ssh'?earlySearchAt(c,{target,scheduled,replay},-Infinity):null;
  const prepareAt=browserPreparationAt(c,{target,scheduled,replay},backend);
  // Finish the second clock check ahead of the short SSH preparation window.
  const calibrationAt=backend==='ssh'&&!replay?prepareAt-30000:prepareAt;
  if(!replay){
    metadata.preparationScheduledAt=new Date(prepareAt).toISOString();
    console.log('[wait] Browser preparation: '+localTime(prepareAt));
  }
  if(!replay&&runnerClockKnown&&now()<calibrationAt)await correctedWait(calibrationAt);
  if(!replay){
    const updated=await verifyClock(c);
    metadata.clock.preparation=updated;
    // Never replace a precise anchor with a less precise fallback.
    if(Number.isFinite(updated.offsetMs)&&(updated.source==='ntp'||calibration.source!=='ntp')){
      calibration=updated;now=anchoredClock(Date.now()+updated.offsetMs);
    }
    if(backend!=='ssh'&&calibration.source!=='ntp')throw Error('Local scheduled search requires a precise NTP clock');
    await saveReport(c,report);
  }
  if(!replay&&backend==='ssh'){
    // If the runner cannot calibrate its clock, use its system time for launch
    // only; the VM still verifies/corrects the precise search schedule.
    if(!Number.isFinite(calibration.offsetMs))console.warn('[clock] SSH preparation scheduled using unverified runner system time');
    if(now()<prepareAt)await correctedWait(prepareAt);
  }
  let searchStarted=null;
  const preparationStarted=now();
  const makeReport=result=>({...rankLive(day,result.rows,target,cutoff,c),pages:result.pages,paginationExhausted:result.exhausted,rankingStatus:result.exhausted||result.limitReached?'final':'provisional',rankingCoverage:result.exhausted?'full-window':result.limitReached?'participant-limit':'incomplete',stopReason:result.reason??null,metadata,...(result.diagnostic?{searchDiagnostic:result.diagnostic}:{}),preparationStartedAt:new Date(preparationStarted).toISOString(),...(searchStarted!==null?{searchStartedAt:new Date(searchStarted).toISOString()}:{}),scheduledAt:new Date(scheduled).toISOString(),...runFields,publication,...(publishProblem?{publicationError:publishProblem}:{})});
  report=makeReport({rows:[],pages:0,exhausted:false,reason:'preparing-browser'});
  await saveReport(c,report);
  console.log('[search] Preparing x-search | max scrolls: '+c.maxScroll+' | wait: '+c.scrollWaitMs+' ms | attempts: '+c.readAttempts);
  const headedTest=backend==='local'&&mode==='test'&&process.env.GITHUB_ACTIONS==='true';
  const screenshotDir=headedTest?process.env.X_SEARCH_SCREENSHOT_DIR:null;
  metadata.backend=backend;
  console.log('[search] Backend: '+backend+' | Browser mode: '+(backend==='ssh'?'VM-managed':headedTest?'headed':'headless')+' | Local screenshots: '+(screenshotDir?'enabled':'disabled'));
  let earlyRows=[],officialTask=null;
  metadata.official={state:'skipped',reason:c.officialSearch?'no-early-snapshot':'disabled'};
  metadata.early=earlyAt===null?{state:'skipped',reason:replay?'replay':backend!=='ssh'?'requires-ssh-cdp':!c.earlySearchWaitMs?'disabled':c.earlySearchWaitMs>=scheduled-target-1000?'not-before-final':'late-start'}:{state:'scheduled',scheduledAt:new Date(earlyAt).toISOString()};
  console.log('[early] State: '+metadata.early.state+(metadata.early.reason?' | '+metadata.early.reason:''));
  console.log('[official] State: '+metadata.official.state+' | '+metadata.official.reason);
  const withEarly=result=>earlyRows.length?{...result,rows:mergeSearchRows(earlyRows,result.rows)}:result;
  const query=liveQuery(target,c);
  const checkpoint=async p=>{
    report=makeReport(withEarly(p.pages===0?{...p,reason:searchStarted===null?'preparing-browser':'search-not-finished'}:p));await saveReport(c,report);
    if(p.pages>0)console.log('[search] Responses: '+p.pages+' | Collected: '+p.rows.length+' | Eligible: '+report.validPosts+' | Participants: '+report.participants);
  };
  const result=await searchWithFallback({onPage:checkpoint,browser:({onPage,onStatus})=>searchX(query,c,{headless:!headedTest,screenshotDir,startAtMs:replay?null:scheduled,earlyAtMs:earlyAt,clockOffsetMs:backend==='local'&&!replay?now()-Date.now():null,onEarly:async p=>{
    earlyRows=p.rows;
    metadata.early={...metadata.early,state:'captured',pages:p.pages,rows:p.rows.length};
    report=makeReport(withEarly({rows:[],pages:0,exhausted:false,reason:'awaiting-final-search'}));
    await saveReport(c,report);
    console.log('[early] Captured: '+earlyRows.length+' | Responses: '+p.pages+' | Eligible: '+report.validPosts);
    if(c.officialSearch){
      metadata.official={state:'checking'};
      const snapshot=report;
      officialTask=checkEarlyOfficial(snapshot,target,cutoff,c,{wait:correctedWait,log:message=>console.log('[official] '+message)});
      console.log('[official] Early supplement scheduled');
    }
  },onStatus:async(message,status)=>{
    onStatus(status);
    if(status.code==='early-page-open'){
      const started=status.startedAtMs??now();
      metadata.early={...metadata.early,state:'collecting',startedAt:new Date(started).toISOString()};
      console.log('[early] Search navigation: '+localTime(started)+' | Schedule offset: '+(started-earlyAt)+' ms');
    }
    if(['clock-verified','clock-corrected'].includes(status.code)){
      metadata.clock={...metadata.clock,vm:{source:status.clockSource,offsetMs:status.offsetMs,uncertaintyMs:status.uncertaintyMs,ntpSynchronized:status.ntpSynchronized}};
      if(calibration.source!=='ntp'&&Number.isSafeInteger(status.nowMs))now=anchoredClock(status.nowMs);
      if(!observation&&!runnerClockKnown&&c.publish&&mode==='live'&&c.observationBeforeSeconds>0){
        observation=notifyObservation(c,{day,mode,runId},target,{now:()=>now(),wait:correctedWait}).catch(()=>({state:'review_required'}));
      }
    }
    if(status.code==='clock-error')metadata.clock={...metadata.clock,vm:{state:'unverified'}};
    if(status.code==='early-skipped')metadata.early={...metadata.early,state:'skipped',reason:status.detail??'unavailable'};
    if(status.code==='early-partial')metadata.early={...metadata.early,reason:status.detail??'temporary-failure'};
    console.log('[search] '+message);
    if(status.code==='browser-ready')console.log('[search] Preparation finished at '+localTime(now()));
    if(status.code==='page-open'&&searchStarted===null){
      const started=status.startedAtMs??now();
      if(searchStarted===null)searchStarted=started;
      console.log('[search] Search navigation: '+localTime(started)+(replay?'':' | Schedule offset: '+(started-scheduled)+' ms'));
      report=makeReport(withEarly({rows:[],pages:0,exhausted:false,reason:'search-not-finished'}));await saveReport(c,report);
    }
  },onPage}),android:async({onPage})=>{
    if(!replay)await correctedWait(scheduled);
    if(searchStarted===null)searchStarted=now();
    return androidFallback(day,query,c,{onPage});
  },onFallback:async({state,reason,browser,fallback})=>{
    const summary=r=>({pages:r.pages,rows:r.rows.length,reason:r.reason??null,diagnostic:r.diagnostic??null});
    metadata.fallback={state,...(reason?{reason}:{}),browser:summary(browser),...(fallback?{android:summary(fallback)}:{})};
    if(state==='started'){metadata.source='android-fallback';metadata.operation='SearchTimelineQuery';}
    console.log('[fallback] Android: '+state+(reason?' ('+reason+')':''));
  }});
  console.log('[search] Primary result: '+(result.exhausted?'complete':'incomplete')+' | Pages: '+result.pages+' | Rows: '+result.rows.length+' | Reason: '+(result.reason??'none'));
  let combined=withEarly(result);
  console.log('[merge] Early: '+earlyRows.length+' | Primary: '+result.rows.length+' | Unique: '+combined.rows.length);
  if(metadata.early.state==='captured')metadata.early.earlyOnlyRows=combined.rows.filter(row=>row.earlyOnly).length;
  else if(earlyAt!==null&&metadata.early.state!=='skipped')metadata.early.state='failed';
  if(!officialTask&&c.officialSearch){
    // A late or skipped early snapshot must not suppress the one-second API supplement.
    // Use the final browser ranking to exclude already discovered users.
    const snapshot=makeReport(combined);
    metadata.official={state:'checking'};
    console.log('[official] No early snapshot; scheduling one-second supplement from final search ranking ('+snapshot.participants+' users)');
    officialTask=checkEarlyOfficial(snapshot,target,cutoff,c,{wait:correctedWait,log:message=>console.log('[official] '+message)});
  }
  if(officialTask){
    console.log('[official] Awaiting supplement result');
    const official=await officialTask;
    metadata.official=official.metadata;
    combined=applyOfficialSupplement(combined,official);
    if(['completed','partial'].includes(official.metadata.state)){
      console.log('[merge] Including official rows: '+official.rows.length+' | Unique: '+combined.rows.length);
      if(official.metadata.state==='partial')console.warn('[official] Partial supplement retained: '+official.metadata.reason);
      console.log('[official] Added: '+official.rows.length+' | Received: '+official.metadata.received+' | Pages: '+official.metadata.pages+' | Excluded: '+official.metadata.excluded+' | Unlisted: '+official.metadata.omitted);
    }else{
      console.warn('[official] Optional supplement failed; continuing with primary search: '+official.metadata.reason);
    }
  }
  const reused=!combined.exhausted&&reuseFirstSecond(makeReport(combined),metadata.official);
  if(reused){
    combined={...combined,limitReached:true,reason:reused.reason};
    metadata.officialFallback=reused;
    console.log('[official] Reused completed first second | Participants: '+reused.participants+' | Recovery requests: 0');
  }else if(!combined.exhausted){
    console.warn('[official] Final search incomplete; starting full-window recovery');
    const notified=await warnOfficialFallback(day);
    if(!notified)console.warn('[official] Discord warning unavailable or failed');
    const recovery=await recoverOfficial(combined,target,cutoff,c,{wait:correctedWait,log:message=>console.log('[official fallback] '+message)});
    combined=recovery.result;
    metadata.officialFallback={...recovery.metadata,discordNotified:notified};
  }
  if(combined.rows.some(row=>row.source==='official')){
    metadata.primarySource=metadata.source;
    const mixed=combined.rows.some(row=>row.source!=='official');
    metadata.source=mixed?'mixed':metadata.officialFallback?'official-fallback':'official-supplement';
    metadata.operation=mixed?metadata.operation+'+RecentSearch':'RecentSearch';
    const enriched=await enrichOfficialProfiles(combined.rows,c,{log:message=>console.log('[profiles] '+message)});
    combined={...combined,rows:enriched.rows};
    metadata.profiles=enriched.summary;
    if(['completed','partial','limited'].includes(metadata.officialFallback?.state))metadata.officialFallback.profiles=enriched.summary;
    else metadata.official.profiles=enriched.summary;
  }
  console.log('[search] API pages | One-second supplement: '+(metadata.official.pages??0)+' | Window recovery: '+(metadata.officialFallback?.pages??0));
  console.log('[ranking] Building '+(combined.exhausted||combined.limitReached?'final':'provisional')+' report');
  report=makeReport(combined);
  await saveReport(c,report);
  console.log('[ranking] JSON/CSV saved');
  if(!rankingReady(report)){failed=true;console.warn('Incomplete search; publication suppressed; reason: '+(combined.reason??'unknown')+'; pages: '+combined.pages+(result.diagnostic?'; diagnostic: '+JSON.stringify(result.diagnostic):''));}
  if(observation){await finishObservation();await saveReport(c,report);}
  console.log('[search] '+(combined.exhausted?'Finished':combined.limitReached?'Finished (participant limit)':'Incomplete')+' | Responses: '+combined.pages+' | Collected: '+combined.rows.length+' | Duration: '+(searchStarted===null?'not started':((now()-searchStarted)/1000).toFixed(1)+' s'));
  console.log('[ranking] Valid posts: '+report.validPosts+' | Participants: '+report.participants+' | Winners: '+report.ranking.filter(r=>r.rank===1).length);
}catch(e){failed=true;console.error('Collection stopped: '+e.message);if(report){report.collectionError=e.message;if(!report.paginationExhausted)report.stopReason='collection-failed';try{await saveReport(c,report)}catch{console.error('Could not save failure report')}}}
if(observation){await finishObservation();if(report){try{await saveReport(c,report)}catch{failed=true;}}}
if(report){try{if((await finalize(report,c,{publisher,publishWinnerPosts:true,today:localDay(now(),c.timezone)})).failed)failed=true;}catch(e){failed=true;console.error('Finalization stopped: '+e.message);}}
console.log('[run] '+(failed?'FAILED':'FINISHED'));
if(failed)process.exitCode=1;
