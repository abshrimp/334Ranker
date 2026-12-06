import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readPage,readSnapshot,extractDefinition,discoverDefinition,discoverBrowserDefinition,compareHarDefinition} from '../src/definitions.mjs';
const url='https://abs.twimg.com/responsive-web/client-web/main.abcd1234.js';
const authEnv={X_WEB_BEARER:'mock',X_SEARCH_AUTH_TOKEN:'search-auth',X_SEARCH_CSRF_TOKEN:'search-csrf',X_POST_AUTH_TOKEN:'post-auth',X_POST_CSRF_TOKEN:'post-csrf',RESULT_SERVER_TOKEN:'receiver'};
const id='abcdefghijklmnopqrstuv';
const html=`<script>window.__INITIAL_STATE__={"featureSwitch":{"defaultConfig":{"flag_a":{"value":false},"flag_b":{"value":true}},"user":{"config":{"flag_a":{"value":"true"}}},"debug":{"flag_b":{"value":false}}}};</script><script src="${url}"></script>`;
const def=(qid=id,keys=['flag_a','flag_b'],toggles=[])=>`x.exports={queryId:"${qid}",operationName:"SearchTimeline",operationType:"query",metadata:{featureSwitches:${JSON.stringify(keys)},fieldToggles:${JSON.stringify(toggles)}}};`;
test('read initial flag values with precedence',()=>{const p=readPage(html);assert.equal(p.mainUrl,url);assert.deepEqual({...p.flags},{flag_a:true,flag_b:false})});
test('resolve dynamic definition',()=>{const d=extractDefinition(def(),readPage(html).flags);assert.equal(d.queryId,id);assert.deepEqual(d.features,{flag_a:true,flag_b:false})});
test('missing flags and unknown toggles default to false; ambiguous IDs fail closed',()=>{const f=readPage(html).flags;assert.deepEqual(extractDefinition(def(id,['missing']),f).features,{missing:false});assert.deepEqual(extractDefinition(def(id,['flag_a'],['newToggle']),f).fieldToggles,{newToggle:false});assert.throws(()=>extractDefinition(def()+def('zyxwvutsrqponmlkjihgfe'),f),/ambiguous/)});
test('each discovery fetches current HTML and JS without credentials',async()=>{const calls=[];let i=0;const fetcher=async(u,o)=>{calls.push(u);assert.equal(o.credentials,'omit');assert.equal(o.redirect,'error');assert.equal(o.cache,'no-store');return new Response(u===url?def(i++? 'zyxwvutsrqponmlkjihgfe':id):html)};assert.equal((await discoverDefinition(fetcher)).definition.queryId,id);assert.equal((await discoverDefinition(fetcher)).definition.queryId,'zyxwvutsrqponmlkjihgfe');assert.deepEqual(calls,['https://x.com/',url,'https://x.com/',url])});
test('public access errors stop without fallback',async()=>{let calls=0;await assert.rejects(discoverDefinition(async()=>{calls++;return new Response('',{status:403})}),/403/);assert.equal(calls,1)});
test('CreateTweet mutation metadata resolved from same bundle',()=>{const flags=readPage(html).flags;const js=def().replace('SearchTimeline','CreateTweet').replace('"query"','"mutation"');const d=extractDefinition(js,flags,'CreateTweet');assert.equal(d.operation,'CreateTweet');assert.deepEqual(d.features,{flag_a:true,flag_b:false});});

test('browser metadata uses public snapshot and downloads only the current CDN bundle',async()=>{
 const snap={scripts:[url,url,'https://example.test/main.js'],featureSwitch:{defaultConfig:{flag_a:{value:true},flag_b:{value:false}}}};
 const calls=[];
 const r=await discoverBrowserDefinition(async(u,o)=>{calls.push(u);assert.equal(o.credentials,'omit');return new Response(def());},false,{pageLoader:async()=>snap});
 assert.equal(r.definition.queryId,id);assert.deepEqual(r.definition.features,{flag_a:true,flag_b:false});assert.deepEqual(calls,[url]);
});
test('browser snapshot supports consumed initial state and rejects missing or ambiguous scripts',()=>{
 assert.equal(readSnapshot({html}).mainUrl,url);
 assert.throws(()=>readSnapshot({scripts:[],featureSwitch:{}}),/candidates: 0/);
 assert.throws(()=>readSnapshot({scripts:[url,url.replace('abcd1234','efgh5678')],featureSwitch:{}}),/candidates: 2/);
});
test('browser denial does not fall back to direct access',async()=>{
 let calls=0;await assert.rejects(discoverBrowserDefinition(async()=>{calls++;throw Error('unexpected fetch');},false,{pageLoader:async()=>{throw Error('Public metadata challenge detected; stopped');}}),/challenge/);assert.equal(calls,0);
});
test('browser subprocess receives only search session cookies, not bearer, post or receiver credentials',async()=>{
 const {browserPage}=await import('../src/browser-metadata.mjs');
 const snapshot=await browserPage({chromium:'/mock/chrome',metadataTimeoutMs:3000,authEnv},async(cmd,args,opts)=>{
  assert.ok(args.includes('/mock/chrome'));assert.ok(args.includes('3000'));
  assert.deepEqual(Object.fromEntries(Object.entries(opts.env).filter(([k])=>/^X_|^RESULT_SERVER_|^GITHUB_TOKEN/.test(k))),{X_METADATA_AUTH_TOKEN:'search-auth',X_METADATA_CSRF_TOKEN:'search-csrf'});
  assert.ok(!args.some(a=>a.includes('search-auth')||a.includes('search-csrf')));
  return {stdout:JSON.stringify({scripts:[url],featureSwitch:{}})};
 });
 assert.equal(snapshot.scripts[0],url);
 await assert.rejects(browserPage({authEnv},async()=>({stdout:'{"error":"Public metadata HTTP 403; stopped"}'})),/403/);
});

test('browser subprocess errors expose only safe diagnostic categories',async()=>{
 const {browserPage}=await import('../src/browser-metadata.mjs');
 await assert.rejects(browserPage({authEnv},async()=>{throw Object.assign(Error('private detail'),{code:'ENOENT'});}),/python-not-found/);
 await assert.rejects(browserPage({authEnv},async()=>{throw Object.assign(Error('private detail'),{killed:true});}),/timeout/);
});

test('inline state fallback parses features without logging raw state',()=>{
 const snap={scripts:[url],inlineState:'window.__INITIAL_STATE__={featureSwitch:{defaultConfig:{flag_a:{value:!0}}}};'};
 assert.deepEqual({...readSnapshot(snap).flags},{flag_a:true});
 assert.throws(()=>readSnapshot({scripts:[url],inlineState:'window.__INITIAL_STATE__={secret:invalid}'}),/Invalid inline initial state/);
});
test('missing search credentials do not launch browser or fall back to post account',async()=>{
 const {browserPage}=await import('../src/browser-metadata.mjs');
 let called=false;
 await assert.rejects(browserPage({authEnv:{X_WEB_BEARER:'mock',X_POST_AUTH_TOKEN:'post-auth',X_POST_CSRF_TOKEN:'post-csrf'}},async()=>{called=true;}),/Missing search credentials/);
 assert.equal(called,false);
});

test('all declared missing features default to false only when live value is absent',()=>{
 const key='responsive_web_made_on_x_label_enabled';
 const js=def(id,['flag_a',key]);
 assert.deepEqual(extractDefinition(js,{flag_a:true}).features,{flag_a:true,[key]:false});
 assert.deepEqual(extractDefinition(js,{flag_a:true,[key]:true}).features,{flag_a:true,[key]:true});
 assert.deepEqual(extractDefinition(js,{flag_a:false,[key]:false}).features,{flag_a:false,[key]:false});
 assert.deepEqual(extractDefinition(def(id,[key,'unknown_feature']),{}).features,{[key]:false,unknown_feature:false});
 assert.deepEqual(extractDefinition(def(id,['unknown_feature','flag_a']),{unknown_feature:'invalid',flag_a:true,unrelated:true}).features,{unknown_feature:false,flag_a:true});
});

const fallbackOpts={metadataAttempts:3,metadataRetryWait:async()=>{},pageLoader:async()=>({scripts:[url],featureSwitch:{defaultConfig:{flag_a:true,flag_b:false}}})};
test('missing Query ID retries three times, then uses matching HAR definition',async()=>{
 let reads=0;const result=await discoverBrowserDefinition(async()=>{reads++;return new Response('no definition');},true,fallbackOpts);
 assert.equal(reads,3);assert.equal(result.definition.queryId,'vLHjqbDv7TPFMBkIIO1nOA');assert.equal(result.postDefinition.queryId,'l4hk8uVGvR-a8kzQ4nOhPA');assert.deepEqual(result.fallbackOperations,['SearchTimeline','CreateTweet']);
 assert.equal(Object.keys(result.definition.features).length,42);assert.equal(Object.keys(result.postDefinition.features).length,39);
});
test('a fresh definition on retry wins over HAR fallback',async()=>{
 let reads=0;const result=await discoverBrowserDefinition(async()=>new Response(++reads===1?'missing':def()),false,fallbackOpts);
 assert.equal(reads,2);assert.equal(result.definition.queryId,id);assert.deepEqual(result.fallbackOperations,[]);
});
test('missing post definition is retried independently of fresh search definition',async()=>{
 let reads=0;const result=await discoverBrowserDefinition(async()=>{reads++;return new Response(def());},true,fallbackOpts);
 assert.equal(reads,3);assert.equal(result.definition.queryId,id);assert.equal(result.postDefinition.queryId,'l4hk8uVGvR-a8kzQ4nOhPA');assert.deepEqual(result.fallbackOperations,['CreateTweet']);
});
test('no fallback or retry on denial, invalid toggle names, ambiguous IDs, or login failure',async()=>{
 for(const [response,error] of [[()=>new Response('',{status:403}),/403/],[()=>new Response('',{status:429}),/429/],[()=>new Response(def(id,['unknown_flag'],['__proto__'])),/invalid metadata key/],[()=>new Response(def()+def('zyxwvutsrqponmlkjihgfe')),/ambiguous/]]){
  let reads=0;await assert.rejects(discoverBrowserDefinition(async()=>{reads++;return response();},false,fallbackOpts),error);assert.equal(reads,1);
 }
 let calls=0;await assert.rejects(discoverBrowserDefinition(async()=>{calls++;return new Response(def());},false,{...fallbackOpts,pageLoader:async()=>{throw Error('Authenticated metadata HTTP 403; stopped');}}),/403/);assert.equal(calls,0);
});

test('observed SearchTimeline field toggles resolve to false and are sent in GET parameters',async()=>{
 const keys=["withPayments","withDmBlocks","withAuxiliaryUserLabels","withArticleRichContentState","withArticlePlainText","withArticleSummaryText","withArticleVoiceOver","withGrokAnalyze","withDisallowedReplyControls"];
 const d=extractDefinition(def(id,['flag_a'],keys),{flag_a:true});
 const expected=Object.fromEntries(keys.map(k=>[k,false]));
 assert.deepEqual(d.fieldToggles,expected);
 const {SearchClient}=await import('../src/search.mjs');
 const client=new SearchClient(d,{bearer:'mock',authToken:'mock',csrfToken:'mock',fetcher:async(u,o)=>{
  assert.equal(o.method,'GET');assert.deepEqual(JSON.parse(u.searchParams.get('fieldToggles')),expected);
  return new Response(JSON.stringify({data:{search_by_raw_query:{search_timeline:{timeline:{instructions:[]}}}}}),{headers:{'content-type':'application/json'}});
 }});
 await client.page('334',null);
 assert.deepEqual(extractDefinition(def(id,['flag_a'],[...keys,'unknown_toggle','withGrokTranslatedBio']),{flag_a:true}).fieldToggles,{...expected,unknown_toggle:false,withGrokTranslatedBio:true});
 assert.deepEqual(extractDefinition(def(id,['flag_a'],keys).replace('SearchTimeline','CreateTweet').replace('"query"','"mutation"'),{flag_a:true},'CreateTweet').fieldToggles,expected);
 assert.throws(()=>new SearchClient({...d,fieldToggles:{withPayments:'false'}},{bearer:'mock',authToken:'mock',csrfToken:'mock'}),/field toggles/);
});

test('CreateTweet includes declared field toggles in a mocked request only',async()=>{
 const {Publisher}=await import('../src/publish.mjs');
 const d=extractDefinition(def(id,['flag_a'],['newToggle']).replace('SearchTimeline','CreateTweet').replace('"query"','"mutation"'),{flag_a:true},'CreateTweet');
 const p=new Publisher(d,{}, {timeoutMs:1000},async(u,o)=>{
  assert.deepEqual(JSON.parse(o.body).fieldToggles,{newToggle:false});
  return new Response(JSON.stringify({data:{create_tweet:{tweet_results:{result:{rest_id:'123'}}}}}),{headers:{'content-type':'application/json'}});
 });
 assert.equal(await p.post('synthetic'), '123');
 assert.throws(()=>new Publisher({...d,fieldToggles:{newToggle:'false'}},{},{timeoutMs:1000}),/Invalid CreateTweet field toggles/);
});

test('Query ID diagnostics compare live and saved HAR metadata without changing selected definition',()=>{
 const live=extractDefinition(def(),readPage(html).flags);
 const actual=compareHarDefinition(live);
 assert.equal(actual.queryId,id);
 assert.equal(actual.harQueryId,'vLHjqbDv7TPFMBkIIO1nOA');
 assert.equal(actual.queryIdMatches,false);
 assert.equal(actual.source,'main.js');
 const matching={...live,queryId:actual.harQueryId};
 assert.equal(compareHarDefinition(matching).queryIdMatches,true);
 assert.equal(compareHarDefinition(matching,true).source,'har-fallback');
 assert.deepEqual(Object.keys(actual).sort(),['operation','source','queryId','harQueryId','queryIdMatches','harCapturedAt'].sort());
});
