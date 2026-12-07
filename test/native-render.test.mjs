import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {render} from '../src/render.mjs';
import {settings} from '../src/settings.mjs';
test('macOS native renderer writes actual scaled PNG with Japanese and color emoji',{skip:process.platform!=='darwin',timeout:120000},async()=>{
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'334-native-'));
 try{
  const c={...settings({}),output};
  const report={day:'2026-12-07',ranking:[{rank:1,userId:'1',username:'example',displayName:'日本語 🍤',elapsedMs:0},{rank:2,userId:'2',username:'long',displayName:'長い名前'.repeat(60),elapsedMs:334}]};
  const shortReport={...report,ranking:[report.ranking[0],{...report.ranking[1],displayName:'短い名前'}]};
  const short=await render(shortReport,c,{avatars:false});
  assert.equal(short.data.readUInt32BE(16),1767);assert.equal(short.data.readUInt32BE(20),351);
  const {png,data}=await render(report,c,{avatars:false});
  assert.equal(data.readUInt32BE(16),1767);assert.ok(data.readUInt32BE(20)>351,'long name must expand its row');
  assert.equal(data.readUInt32BE(20)%c.scale,0);
  assert.deepEqual(await fs.readFile(png),data);
  assert.deepEqual(await fs.readdir(output),['2026-12-07.png']);
 }finally{await fs.rm(output,{recursive:true,force:true});}
});
