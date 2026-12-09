// structure of recorded requests and the first place two of them differ (prompt order: tools, system, messages). Prints sizes and positions only, no content except short hashes/labels.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const dir = process.argv[2], show = process.argv.includes('--show');
const files = readdirSync(dir).filter(f => f.endsWith('.json')).sort();
const h = s => createHash('sha1').update(s).digest('hex').slice(0, 6);
const load = f => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const blocks = body => { // flatten to ordered segments [{where, text, cc}]
  const segs = [];
  for (const [i, tool] of (body.tools ?? []).entries()) segs.push({ where: `tool[${i}] ${tool.name}`, text: JSON.stringify(tool), cc: Boolean(tool.cache_control) });
  const sys = typeof body.system === 'string' ? [{ text: body.system }] : body.system ?? [];
  for (const [i, b] of sys.entries()) segs.push({ where: `system[${i}]`, text: b.text, cc: Boolean(b.cache_control) });
  for (const [i, m] of (body.messages ?? []).entries()) { const c = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content; for (const [j, b] of c.entries()) segs.push({ where: `msg[${i}].${m.role}[${j}] ${b.type}`, text: b.type === 'text' ? b.text : JSON.stringify(b), cc: Boolean(b.cache_control) }); }
  return segs;
};
const summary = f => { const b = load(f); const s = blocks(b); return { f, model: b.model, tools: (b.tools ?? []).length, max: b.max_tokens, thinking: JSON.stringify(b.thinking ?? null), out: JSON.stringify(b.output_config ?? null), n: s.length, chars: s.reduce((a, x) => a + x.text.length, 0), segs: s }; };
const mains = files.map(summary).filter(x => x.tools > 5 && x.n >= 3);
console.log('requests', files.length, 'main (tools>5):', mains.map(x => x.f + ':' + x.model).join(' '));
for (const m of mains.slice(0, Number(process.env.SHOW ?? 2))) { console.log('==', m.f, m.model, 'tools', m.tools, 'thinking', m.thinking, 'out', m.out); let acc = 0; for (const s of m.segs) { acc += s.text.length; if (!s.where.startsWith('tool[') || show) console.log('%s %s %s %s %s', String(acc).padStart(7), s.cc ? 'CC' : '  ', s.where.padEnd(34), String(s.text.length).padStart(6), h(s.text)); } }
// first divergence of the first request of each of two sessions: pass --a=<file> --b=<file>
const arg = n => process.argv.find(x => x.startsWith(`--${n}=`))?.split('=')[1];
if (arg('a') && arg('b')) { const A = summary(arg('a')), B = summary(arg('b')); let acc = 0; for (let i = 0; i < Math.max(A.segs.length, B.segs.length); i++) { const x = A.segs[i], y = B.segs[i]; if (!x || !y) { console.log('one ends at seg', i); break; } if (x.where.split(' ')[0] !== y.where.split(' ')[0] || x.text !== y.text) { let k = 0; while (k < Math.min(x.text.length, y.text.length) && x.text[k] === y.text[k]) k++; console.log(`first differing segment #${i}: ${x.where} | ${y.where}; same for the first ${acc + k} chars of ${A.chars} (${(100 * (acc + k) / A.chars).toFixed(1)}%), at char ${k} of the segment`); if (process.argv.includes('--ctx')) console.log('A:', JSON.stringify(x.text.slice(Math.max(0, k - 60), k + 100)), '\nB:', JSON.stringify(y.text.slice(Math.max(0, k - 60), k + 100))); break; } acc += x.text.length; } }
