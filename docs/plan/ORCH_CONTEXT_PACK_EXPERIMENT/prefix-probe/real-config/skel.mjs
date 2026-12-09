// Prints the segments of one recorded request body (system blocks, message blocks, their cache_control markers).
// node skel.mjs <request .json from the proxy>
import { readFileSync } from 'node:fs';
const b = JSON.parse(readFileSync(process.argv[2], 'utf8'));
console.log('keys', Object.keys(b).join(','), 'tools', b.tools?.length, 'msgs', b.messages.length);
const sys = typeof b.system === 'string' ? [{text:b.system}] : b.system;
sys.forEach((s,i)=>console.log(`system[${i}] len ${s.text.length} cc ${JSON.stringify(s.cache_control??null)} :: ${s.text.slice(0,100).replace(/\n/g,'\n')}`));
b.messages.forEach((m,i)=>{const c=typeof m.content==='string'?[{type:'text',text:m.content}]:m.content;c.forEach((x,j)=>{const t=x.type==='text'?x.text:JSON.stringify(x);console.log(`msg[${i}] ${m.role}[${j}] len ${t.length} cc ${JSON.stringify(x.cache_control??null)} :: ${t.slice(0,160).replace(/\n/g,'\n')}`)})});
