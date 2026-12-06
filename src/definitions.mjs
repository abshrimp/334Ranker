import {HAR_DEFINITIONS} from './har-definitions.mjs';
import {browserPage} from './browser-metadata.mjs';
import {retry,retryAfterMs} from './retry.mjs';
// Metadata discovery adapted from Tweet Cleaner src/static.mjs and core.mjs.
// Read authorized page metadata and public CDN assets; never evaluate downloaded source as Node.js code.
const MAX = 20_000_000;
// Known read options, matching Tweet Cleaner src/static.mjs.
const SEARCH_TOGGLE_DEFAULTS=Object.freeze({"withPayments":false,"withDmBlocks":false,"withAuxiliaryUserLabels":false,"withArticleRichContentState":false,"withArticlePlainText":false,"withArticleSummaryText":false,"withArticleVoiceOver":false,"withGrokAnalyze":false,"withDisallowedReplyControls":false,"isDelegate":false,"withGrokTranslatedBio":true});
// Use false for missing boolean features declared by the current operation metadata.
// Never invent feature names or override a live value.
const mainPattern = /^https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/main\.[A-Za-z0-9_-]+\.js$/;
const safeKey = k => typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(k) && !['__proto__','constructor','prototype'].includes(k);
function check(ok,message){if(!ok)throw Error(message);}
export function parseLiteral(s){
 let i=0;const ws=()=>{while(i<s.length&&/\s/.test(s[i]))i++;};
 function str(){const q=s[i++];let raw='';while(i<s.length){const c=s[i++];if(c===q)return q==='"'?JSON.parse('"'+raw+'"'):raw.replace(/\\(['\\])/g,'$1');if(c==='\\')raw+=c+(s[i++]??'');else raw+=c;}throw Error('unterminated string');}
 function val(depth=0){check(depth<=40,'literal depth');ws();const c=s[i];if(c==='"'||c==="'")return str();
  if(c==='{'||c==='['){i++;const o=c==='{'?Object.create(null):[],end=c==='{'?'}':']';ws();while(s[i]!==end){check(i<s.length,'unterminated literal');if(c==='{'){const quoted=s[i]==='"'||s[i]==="'";const k=quoted?str():/^[\w$]+/.exec(s.slice(i))?.[0];check(k&&!['__proto__','constructor','prototype'].includes(k),'invalid key');if(!quoted)i+=k.length;ws();check(s[i++]===':','expected colon');o[k]=val(depth+1);}else o.push(val(depth+1));ws();if(s[i]===end)break;check(s[i++]===',','expected comma');ws();}i++;return o;}
  const m=/^(?:!0|!1|true|false|null|void\s+0|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(s.slice(i))?.[0];check(m,'unsupported literal');i+=m.length;return m==='!0'||m==='true'?true:m==='!1'||m==='false'?false:m==='null'||m.startsWith('void')?null:Number(m);
 }return val();
}
export function readPage(html){
 check(typeof html==='string'&&html.length<=MAX,'invalid HTML size');
 const urls=new Set();let state=null;
 for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
  const src=/\bsrc\s*=\s*(["'])(.*?)\1/i.exec(m[1])?.[2];if(src){if(mainPattern.test(src))urls.add(src);continue;}
  const a=/\bwindow\.__INITIAL_STATE__\s*=\s*(?=\{)/.exec(m[2]);if(!a)continue;
  check(state===null,'multiple initial states');state=parseLiteral(m[2].slice(a.index+a[0].length));
 }
 return readSnapshot({scripts:[...urls],featureSwitch:state?.featureSwitch});
}
export function readSnapshot(snapshot){
 if(typeof snapshot?.html==='string')return readPage(snapshot.html);
 const urls=new Set((Array.isArray(snapshot?.scripts)?snapshot.scripts:[]).filter(u=>typeof u==='string'&&mainPattern.test(u)));
 check(urls.size===1,'cannot identify a unique current main.js (candidates: '+urls.size+')');
 let featureSwitch=snapshot?.featureSwitch;
 if(!featureSwitch&&typeof snapshot?.inlineState==='string'){
  check(snapshot.inlineState.length<=MAX,'invalid inline state size');
  const a=/\bwindow\.__INITIAL_STATE__\s*=\s*(?=\{)/.exec(snapshot.inlineState);
  check(a,'initial state assignment missing');
  try{featureSwitch=parseLiteral(snapshot.inlineState.slice(a.index+a[0].length))?.featureSwitch;}catch{throw Error('Invalid inline initial state; stopped');}
 }
 check(featureSwitch,'featureSwitch missing from page');
 const flags=Object.create(null), state={featureSwitch};
 // Same precedence as Tweet Cleaner. Features can differ between accounts; posting account flags remain unverified.
 for(const config of [state.featureSwitch.defaultConfig,state.featureSwitch.user?.config,state.featureSwitch.debug]){
  if(!config||typeof config!=='object')continue;
  for(const [k,entry] of Object.entries(config)){if(!safeKey(k))continue;const v=entry&&typeof entry==='object'?entry.value:entry;if(v===true||v==='true'||v==='!0')flags[k]=true;else if(v===false||v==='false'||v==='!1')flags[k]=false;else delete flags[k];}
 }return {mainUrl:[...urls][0],flags};
}
export function extractDefinition(js,flags,operation="SearchTimeline"){
 check(typeof js==='string'&&js.length<=MAX,'invalid main.js size');
 const re=/\{\s*(?:queryId|["']queryId["'])\s*:\s*["']([\w-]+)["']\s*,\s*(?:operationName|["']operationName["'])\s*:\s*["']([\w]+)["']|\{\s*(?:operationName|["']operationName["'])\s*:\s*["']([\w]+)["']\s*,\s*(?:queryId|["']queryId["'])\s*:\s*["']([\w-]+)["']/g;
 const defs=new Map();
 for(const m of js.matchAll(re)){const id=m[1]??m[4],name=m[2]??m[3];if(name!==operation)continue;check(/^[A-Za-z0-9_-]{20,64}$/.test(id),'invalid query ID');const d=parseLiteral(js.slice(m.index,m.index+40000));const meta=d.metadata;check(d.queryId===id&&d.operationName===name&&d.operationType===(operation==='CreateTweet'?'mutation':'query'),'unexpected operation');check(Array.isArray(meta?.featureSwitches)&&Array.isArray(meta?.fieldToggles),'missing operation metadata');check([...meta.featureSwitches,...meta.fieldToggles].every(safeKey),'invalid metadata key');const sig=JSON.stringify([id,[...new Set(meta.featureSwitches)].sort(),[...new Set(meta.fieldToggles)].sort()]);defs.set(sig,{id,keys:[...new Set(meta.featureSwitches)],toggles:[...new Set(meta.fieldToggles)]});}
 if(defs.size===0){const error=Error(operation+' definition missing');error.code='QUERY_DEFINITION_MISSING';throw error;}
 check(defs.size===1,operation+' definition ambiguous');const {id,keys,toggles}=[...defs.values()][0];check(keys.length,'missing feature keys');
 // Feature switches are booleans; field toggles remain request-specific.
 const live=k=>Object.hasOwn(flags,k)&&typeof flags[k]==='boolean';
 const defaults=operation==='SearchTimeline'?SEARCH_TOGGLE_DEFAULTS:{};
 const unknown=toggles.filter(k=>!Object.hasOwn(defaults,k));
 if(unknown.length)console.warn(operation+' field toggle compatibility defaults: '+unknown.join(', '));
 const fieldToggles=Object.fromEntries(toggles.map(k=>[k,Object.hasOwn(defaults,k)?defaults[k]:false]));
 const fallbackKeys=keys.filter(k=>!live(k));
 if(fallbackKeys.length)console.warn(operation+' feature compatibility defaults: '+fallbackKeys.join(', '));
 return {operation,queryId:id,features:Object.fromEntries(keys.map(k=>[k,live(k)?flags[k]:false])),fieldToggles,variables:{count:20,querySource:'typed_query',product:'Latest',withGrokTranslatedBio:false,withQuickPromoteEligibilityTweetFields:false}};
}
async function publicText(url,fetcher){
 const res=await fetcher(url,{credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
 if(!res.ok){const e=Error(`Public metadata HTTP ${res.status}; stopped`);e.status=res.status;e.retryAfter=retryAfterMs(res.headers.get('retry-after'));throw e;}const body=await res.text();check(body.length<=MAX,'metadata resource too large');return body;
}
// Compare only non-secret, validated operation metadata with the saved HAR snapshot.
export function compareHarDefinition(definition, fallback=false){
 const har=HAR_DEFINITIONS[definition.operation];
 if(!har)throw Error('No saved HAR definition for operation');
 return {
  operation:definition.operation,
  source:fallback?'har-fallback':'main.js',
  queryId:definition.queryId,
  harQueryId:har.queryId,
  queryIdMatches:definition.queryId===har.queryId,
  harCapturedAt:har.capturedAt
 };
}
export async function discoverDefinition(fetcher=fetch,includePost=false,options={}){
 const read=url=>retry(()=>publicText(url,fetcher),{attempts:options.readAttempts??1,baseMs:options.retryBaseMs,maxDelayMs:options.retryMaxDelayMs});
 const page=options.pageLoader?readSnapshot(await options.pageLoader(options)):readPage(await read('https://x.com/'));
 const js=await read(page.mainUrl);
 const fallbackOperations=[];
 const resolve=operation=>{
  try{return extractDefinition(js,page.flags,operation);}
  catch(e){
   // Only after an authenticated page and current CDN bundle have been read
   // successfully. Never fall back on HTTP/access errors or conflicting IDs.
   if(e.code!=='QUERY_DEFINITION_MISSING'||options.allowMissingFallback!==true)throw e;
   const {capturedAt,...definition}=HAR_DEFINITIONS[operation];
   fallbackOperations.push(operation);
   console.warn(operation+' Query ID missing after retries; using HAR definition captured '+capturedAt);
   return structuredClone(definition);
  }
 };
 const d=resolve('SearchTimeline');
 let postDefinition=null,postError=null;
 if(includePost){try{postDefinition=resolve("CreateTweet");}catch(e){if(e.code==='QUERY_DEFINITION_MISSING'&&options.retryMissingPost)throw e;postError=e.message;}}
 return {definition:d,postDefinition,postError,source:page.mainUrl,fallbackOperations};
}

export function discoverBrowserDefinition(fetcher=fetch,includePost=false,options={}){
 const attempts=options.metadataAttempts??3;
 if(!Number.isSafeInteger(attempts)||attempts<1||attempts>5)throw Error('Invalid METADATA_ATTEMPTS');
 return retry(attempt=>discoverDefinition(fetcher,includePost,{...options,pageLoader:options.pageLoader??browserPage,
  retryMissingPost:attempt<attempts,allowMissingFallback:attempt===attempts}),{
  attempts,baseMs:options.retryBaseMs,maxDelayMs:options.retryMaxDelayMs,
  shouldRetry:e=>e?.code==='QUERY_DEFINITION_MISSING',
  wait:options.metadataRetryWait,
  onRetry:attempt=>console.warn('Query ID not found; refreshing metadata ('+attempt+'/'+attempts+')')
 });
}
