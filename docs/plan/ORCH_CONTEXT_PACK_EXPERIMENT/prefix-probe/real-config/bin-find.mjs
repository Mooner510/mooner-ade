// node bin-find.mjs <needle> [before=300] [after=600] [max=5]  : print slices of claude.exe around literal matches
import { readFileSync } from 'node:fs';
const buf = readFileSync('C:/Users/hsung/.local/bin/claude.exe');
const [needle, b = '300', a = '600', max = '5'] = process.argv.slice(2);
let i = 0, n = 0;
while ((i = buf.indexOf(needle, i)) >= 0 && n < Number(max)) { console.log(`@${i}: ` + buf.subarray(Math.max(0, i - Number(b)), i + Number(a)).toString('latin1').replace(/[^\x20-\x7e]/g, '.') + '\n'); i += needle.length; n++; }
console.log('matches shown', n);
