import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {displayRows} from './live-ranking.mjs';

const exec=promisify(execFile);
const renderer=fileURLToPath(new URL('../scripts/render_table.swift',import.meta.url));
export const layout=Object.freeze({width:589,titleHeight:36,headerHeight:23,rowHeight:29,columns:Object.freeze([45,35,250,170,89]),headers:Object.freeze(['Rank','','Name','ID','Result [sec]'])});
async function avatar(url,c){
 try{
  const u=new URL(url);
  if(u.origin!=='https://pbs.twimg.com'||!['/profile_images/','/sticky/default_profile_images/'].some(p=>u.pathname.startsWith(p)))return null;
  const r=await fetch(u,{redirect:'error',signal:AbortSignal.timeout(c.avatarTimeoutMs)});
  const type=r.headers.get('content-type')?.split(';')[0];
  if(!r.ok||!['image/jpeg','image/png','image/webp','image/gif'].includes(type))return null;
  const b=Buffer.from(await r.arrayBuffer());return b.length>1000000?null:b.toString('base64');
 }catch{return null;}
}
export async function rankingModel(report,c,{avatars=true}={}){
 const rows=displayRows(report,c);
 return {title:`${report.rankingStatus==='limited'?'Limited — ':report.paginationExhausted===false?'Provisional — ':''}${c.topText.replaceAll('{top}',String(c.top))} (${report.day.replaceAll('-','/')})`,scale:c.scale,...layout,rows:await Promise.all(rows.map(async(r,i)=>({
  rank:['🏆','🥈','🥉'][r.rank-1]??String(r.rank),medal:r.rank>=1&&r.rank<=3,
  name:r.displayName&&r.displayName!=='︎︎'?r.displayName:r.username??r.userId,
  username:/^[A-Za-z0-9_]{1,15}$/.test(r.username??'')?'@'+r.username:'—',
  result:(r.elapsedMs/1000).toFixed(3),
  background:i%2?'#ffffff':'#efefef',
  resultColor:r.elapsedMs===0?'#ff0000':r.elapsedMs===c.specialMs?'#008000':r.elapsedMs<c.nearMs?'#ff7f50':'#000000',
  avatar:avatars?await avatar(r.avatar,c):null
 })))};
}
export async function render(report,c,{avatars=true}={}){
 if(process.platform!=='darwin')throw Error('Native PNG rendering requires macOS');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(report.day))throw Error('Invalid report date');
 await fs.mkdir(c.output,{recursive:true});
 const png=path.resolve(c.output,report.day+'.png'),model=await rankingModel(report,c,{avatars});
 const tmp=await fs.mkdtemp(path.join(path.resolve(c.output),'.render-'));
 try{
  const input=path.join(tmp,'input.json'),output=path.join(tmp,'ranking.png');
  await fs.writeFile(input,JSON.stringify(model),{mode:0o600});
  const args=[renderer,input,output];
  if(process.env.RANKING_FONT_PATH)args.push(process.env.RANKING_FONT_PATH);
  const env=Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL','DEVELOPER_DIR','SDKROOT'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
  const {stdout}=await exec('/usr/bin/swift',args,{env,timeout:c.renderTimeoutMs??120000,maxBuffer:1000000});
  const height=Number(stdout.trim());
  const minHeight=layout.titleHeight+layout.headerHeight+layout.rowHeight*model.rows.length;
  if(!Number.isSafeInteger(height)||height<minHeight||layout.width*height*c.scale*c.scale>64_000_000)throw Error('Unexpected renderer height');
  const data=await fs.readFile(output);
  if(data.length<24||data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||data.readUInt32BE(16)!==layout.width*c.scale||data.readUInt32BE(20)!==height*c.scale)throw Error('Unexpected PNG dimensions or format');
  await fs.rename(output,png);
  return {png,data};
 }finally{await fs.rm(tmp,{recursive:true,force:true});}
}
