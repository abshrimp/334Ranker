import fs from 'node:fs/promises';import {settings} from '../src/settings.mjs';import {render} from '../src/render.mjs';
const file=process.argv[2];if(!file)throw Error('Usage: node scripts/render.mjs report.json [--no-avatars]');const report=JSON.parse(await fs.readFile(file,'utf8'));const r=await render(report,settings(),{avatars:!process.argv.includes('--no-avatars')});console.log(r.png);
