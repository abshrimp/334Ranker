const formatters=new Map();
export const DEFAULT_TIMEZONE='Asia/Tokyo';
function formatter(zone){
 if(!formatters.has(zone)){
  try{formatters.set(zone,new Intl.DateTimeFormat('en-CA',{timeZone:zone,calendar:'iso8601',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'}));}
  catch{throw Error('Invalid TARGET_TIMEZONE');}
 }
 return formatters.get(zone);
}
export function validateTimezone(zone){
 if(typeof zone!=='string'||!zone||/^[+-]/.test(zone))throw Error('Invalid TARGET_TIMEZONE');
 formatter(zone);return zone;
}
function localParts(now,zone){return Object.fromEntries(formatter(zone).formatToParts(now).map(({type,value})=>[type,value]));}
function localISO(now,zone){const p=localParts(now,zone);return `${p.year.padStart(4,'0')}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${p.fractionalSecond}`;}
export function localDay(now=Date.now(),zone=DEFAULT_TIMEZONE){return localISO(now,zone).slice(0,10);}
export function localTimestamp(day,clock,zone=DEFAULT_TIMEZONE){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(clock))throw Error('Invalid day or time');
 validateTimezone(zone);
 const local=day+'T'+clock, naive=Date.parse(local+'Z');
 if(!Number.isFinite(naive)||new Date(naive).toISOString().slice(0,-1)!==local)throw Error('Invalid day');
 // Gather offsets on both sides of a possible transition, then round-trip each candidate.
 // Reject gaps and folds rather than silently selecting a different wall-clock instant.
 const offsets=new Set();
 for(let hours=-36;hours<=36;hours+=6){
  const sample=naive+hours*3600000;
  offsets.add(Date.parse(localISO(sample,zone)+'Z')-sample);
 }
 const candidates=[...offsets].map(offset=>naive-offset).filter(t=>localISO(t,zone)===local);
 if(candidates.length!==1)throw Error(candidates.length?'Ambiguous TARGET_TIME in TARGET_TIMEZONE':'Nonexistent TARGET_TIME in TARGET_TIMEZONE');
 return candidates[0];
}
