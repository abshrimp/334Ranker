import fs from 'node:fs/promises';
import {definitionFromHar} from './src/search.mjs';
if(process.argv.length!==3){console.error('Usage: node update-definition.mjs path/to/export.har');process.exit(1)}
const d=definitionFromHar(JSON.parse(await fs.readFile(process.argv[2],'utf8')));await fs.writeFile('config/search.json',JSON.stringify(d,null,2)+'\n');console.log('Updated non-secret search definition');
