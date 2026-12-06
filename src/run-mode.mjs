import {jstDay} from './collector.mjs';
import {targetFor} from './settings.mjs';

// A test replays a completed time window, not a live scheduled run.
export function selectRun(c,args=[],env=process.env,now=Date.now()){
  const mode=args.includes('--test')?'test':(env.RUN_MODE||'live');
  if(!['test','live'].includes(mode))throw Error('Invalid RUN_MODE');
  const supplied=args.filter(a=>a&&!a.startsWith('--'));
  if(supplied.length>1)throw Error('Specify at most one target date');
  const daysAgo=Number(env.TEST_DAYS_AGO||'1');
  if(mode==='test'&&(!Number.isSafeInteger(daysAgo)||daysAgo<0||daysAgo>3650))throw Error('Invalid TEST_DAYS_AGO');
  const day=supplied[0]||(mode==='test'?jstDay(now-daysAgo*86400000):jstDay(now));
  const target=targetFor(day,c),scheduled=target+c.waitMs,cutoff=target+c.endMs;
  if(scheduled<=cutoff)throw Error('SEARCH_WAIT_MS must be greater than SEARCH_END_OFFSET_MS');
  if(mode==='test'&&now<scheduled)throw Error('Test target window has not ended (JST)');
  const replay=mode==='test'||day<jstDay(now);
  return {mode,day,target,scheduled,cutoff,replay};
}

// Test opt-in is independent of live posting, and cannot be re-enabled by finalization.
export function isolateTest(c,mode,{initial=false}={}){
  c.mode=mode==='test'?'test':'live';
  if(c.mode==='test')c.publish=c.testPublish===true&&(initial||c.publish===true);
  return c;
}
export function publicationText(c,text){return c.mode==='test'?c.testPrefix+text:text;}
export function publicationDateAllowed(c,report,today){
  return report.mode==='test'?c.mode==='test'&&c.testPublish===true&&report.testPublishRequested===true:report.day===today;
}
