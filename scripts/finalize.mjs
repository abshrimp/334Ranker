import fs from 'node:fs/promises';
import {settings} from '../src/settings.mjs';
import {finalize} from '../src/finalize.mjs';
const file=process.argv[2];if(!file)throw Error('Usage: node scripts/finalize.mjs report.json');
const report=JSON.parse(await fs.readFile(file,'utf8'));
const c=settings();c.publish=false; // standalone finalization only renders and delivers
if((await finalize(report,c)).failed)process.exitCode=1;
