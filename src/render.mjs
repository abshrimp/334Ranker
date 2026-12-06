import fs from 'node:fs/promises';import path from 'node:path';import {fileURLToPath} from 'node:url';import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {displayRows} from './live-ranking.mjs';
const exec=promisify(execFile);const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clients=new Set(["Twitter for iPhone", "Twitter for Android", "Twitter Web Client", "TweetDeck", "TweetDeck Web App", "Twitter for iPad", "Twitter for Mac", "Twitter Web App", "Twitter Lite", "Mobile Web (M2)", "Twitter for Windows", "Janetter", "Janetter for Android", "Janetter Pro for iPhone", "Janetter for Mac", "Janetter Pro for Android", "Tweetbot for iΟS", "Tweetbot for iOS", "Tweetbot for Mac", "twitcle plus", "ツイタマ", "ツイタマ for Android", "ツイタマ+ for Android", "Sobacha", "SobaCha", "Metacha", "MetaCha", "MateCha", "ツイッターするやつ", "ツイッターするやつγ", "ツイッターするやつγ pro", "jigtwi", "feather for iOS", "hamoooooon", "Hel2um on iOS", "Hel1um Pro on iOS", "Hel1um on iOS", "undefined"]);
const plain=s=>String(s??'').replace(/<[^>]*>/g,'').replace(/&amp;/g,'&').replace(/&quot;/g,'"');
async function avatar(url,c){try{const u=new URL(url);if(u.origin!=='https://pbs.twimg.com'||!u.pathname.startsWith('/profile_images/'))return '';const r=await fetch(u,{redirect:'error',signal:AbortSignal.timeout(c.avatarTimeoutMs)});const type=r.headers.get('content-type')?.split(';')[0];if(!r.ok||!['image/jpeg','image/png','image/webp','image/gif'].includes(type))return '';const b=Buffer.from(await r.arrayBuffer());if(b.length>1000000)return '';return `data:${type};base64,${b.toString('base64')}`;}catch{return '';}}
const cssPath=fileURLToPath(new URL('../templates/ranking.css',import.meta.url));
const pythonRenderer=fileURLToPath(new URL('../scripts/render_table.py',import.meta.url));
export async function rankingHtml(report,c,{avatars=true}={}){
 const rows=displayRows(report,c),images=await Promise.all(rows.map(r=>avatars?avatar(r.avatar,c):''));
 const body=rows.map((r,i)=>{
  const rank=['🏆','🥈','🥉'][r.rank-1]??r.rank;
  const src=plain(r.source)||'undefined';
  const rowClass=i%2?'s3':'s5';
  const cls=r.elapsedMs===0?'s8':r.elapsedMs===c.specialMs?'s9':r.elapsedMs<c.nearMs?'s7':'s6';
  let name=r.displayName&&r.displayName!=='︎︎'?r.displayName:r.username??r.userId;
  if(name?.startsWith("'"))name="'"+name;
  return `<tr style="height:29px"><td class="${rowClass} rank">${r.rank<=3?`<span class="medal">${rank}</span>`:rank}</td><td class="${rowClass} img"><div style="width:29px;height:29px"><img ${images[i]?`src="${images[i]}"`:''} style="width:inherit;height:inherit;object-fit:scale-down;object-position:left bottom;"></div></td><td class="${rowClass} name">${esc(name)}</td><td class="${rowClass} ${cls} time">${(r.elapsedMs/1000).toFixed(3)}</td><td class="${rowClass} source"${clients.has(src)?'':' style="color:#a9a9a9"'}>${esc(src)}</td></tr>`;
 }).join('');
 const css=await fs.readFile(cssPath,'utf8');
 return `<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><style>${css}</style></head><body><div class="ritz grid-container" dir="ltr"><table class="waffle no-grid" cellspacing="0" cellpadding="0"><thead><tr>${[45,35,250,89,170].map((w,i)=>`<th id="0C${i}" style="width:${w}px;" class="column-headers-background"></th>`).join('')}</tr></thead><tbody id="table"><tr style="height:36px"><td class="s0" dir="ltr" colspan="5" id="title">${esc(c.topText.replaceAll('{top}',String(c.top)))} (${esc(report.day.replaceAll('-','/'))})</td></tr><tr style="height:23px"><td class="s1" dir="ltr">Rank</td><td class="s1"></td><td class="s2" dir="ltr">Name</td><td class="s1" dir="ltr">Result [sec]</td><td class="s1" dir="ltr">Source</td></tr>${body}</tbody></table></div></body></html>`;
}
export async function render(report,c,{avatars=true}={}){
 await fs.mkdir(c.output,{recursive:true});const base=path.resolve(c.output,report.day),html=base+'.html',png=base+'.png';
 await fs.writeFile(html,await rankingHtml(report,c,{avatars}));
 const args=[pythonRenderer,html,png,'--chromium',c.chromium,'--scale',String(c.scale)];
 if(process.env.REQUIRE_APPLE_EMOJI==='true')args.push('--require-apple-emoji');
 if(process.env.RANKING_FONT_PATH)args.push('--font',process.env.RANKING_FONT_PATH);
 if(process.env.HTML2CANVAS_PATH)args.push('--html2canvas',process.env.HTML2CANVAS_PATH);
 await fs.rm(png,{force:true});
 await exec(process.env.PYTHON_PATH||'python3',args,{timeout:c.renderTimeoutMs??120000,maxBuffer:1000000});
 const data=await fs.readFile(png);
 if(data.readUInt32BE(16)!==589*c.scale)throw Error('Unexpected PNG width');
 if(data.readUInt32BE(20)<(59+29*displayRows(report,c).length)*c.scale)throw Error('PNG clipped');
 return {html,png,data};
}
