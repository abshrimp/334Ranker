import glyphs from './glyphs.mjs';
const enc=new TextEncoder();
function u32(n){return Uint8Array.of(n>>>24,n>>>16,n>>>8,n)}
function concat(...parts){const b=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let i=0;for(const p of parts){b.set(p,i);i+=p.length}return b}
function crc(b){let c=0xffffffff;for(const x of b){c^=x;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0)}return(c^0xffffffff)>>>0}
function chunk(name,data){const b=concat(enc.encode(name),data);return concat(u32(data.length),b,u32(crc(b)))}
export async function rankingPng(report){
 const rows=report.ranking.slice(0,10),w=800,h=200+rows.length*44, stride=w*3+1, raw=new Uint8Array(h*stride);
 function rect(x,y,ww,hh,c){for(let j=Math.max(y,0);j<Math.min(y+hh,h);j++)for(let i=Math.max(x,0);i<Math.min(x+ww,w);i++){const p=j*stride+1+i*3;raw[p]=c[0];raw[p+1]=c[1];raw[p+2]=c[2]}}
 function text(s,x,y,scale,c){for(const ch of String(s)){const g=glyphs[ch]??glyphs['?'];for(let j=0;j<12;j++)for(let i=0;i<8;i++)if(g[j]&(1<<i))rect(x+i*scale,y+j*scale,scale,scale,c);x+=8*scale}}
 const dark=[17,30,48], white=[242,247,252], muted=[166,185,209], blue=[89,204,255];
 rect(0,0,w,h,dark);rect(0,0,8,h,blue);text('334 DAILY RANKING',32,20,4,white);text(report.day+'  JST',34,76,2,muted);text(`${report.participants} PARTICIPANTS`,34,109,3,blue);text(report.complete?'TOP 10 / SEARCH RESULTS':'TOP 10 / PARTIAL OR IMPORTED',34,160,2,muted);
 for(let i=0;i<rows.length;i++){const r=rows[i],y=190+i*44;rect(24,y,752,40,i%2?[28,43,63]:[35,53,77]);text(String(r.rank).padStart(2,'0'),40,y+8,2,blue);text(r.username?'@'+r.username:'ID '+r.userId,105,y+8,2,white);text(r.timeJst,555,y+8,2,white)}
 const compressed=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
 return concat(Uint8Array.of(137,80,78,71,13,10,26,10),chunk('IHDR',concat(u32(w),u32(h),Uint8Array.of(8,2,0,0,0))),chunk('IDAT',compressed),chunk('IEND',new Uint8Array()));
}
