// compares the first requests of the sessions recorded by the proxy: segment order, cache breakpoints (CC), which segments are byte-identical between two sessions, and the line diff of the environment block
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const dir = process.argv[2];
const h = s => createHash('sha1').update(s).digest('hex').slice(0, 6);
const segsOf = body => {
  const segs = [];
  for (const [i, t] of (body.tools ?? []).entries()) segs.push({ where: `tool[${i}]`, name: t.name, text: JSON.stringify(t), cc: Boolean(t.cache_control) });
  const sys = typeof body.system === 'string' ? [{ text: body.system }] : body.system ?? [];
  for (const [i, b] of sys.entries()) segs.push({ where: `system[${i}]`, text: b.text, cc: Boolean(b.cache_control) });
  for (const [i, m] of body.messages.entries()) { const c = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content; for (const [j, b] of c.entries()) segs.push({ where: `msg[${i}].${m.role}[${j}]`, text: b.type === 'text' ? b.text : JSON.stringify(b), cc: Boolean(b.cache_control) }); }
  return segs;
};
const files = readdirSync(dir).filter(f => f.endsWith('.json')).sort();
const firsts = files.map(f => ({ f, body: JSON.parse(readFileSync(join(dir, f), 'utf8')) })).filter(x => (x.body.tools ?? []).length > 5 && x.body.messages.length === 2);
console.log('first requests:', firsts.map(x => x.f).join(' '));
const S = firsts.map(x => ({ f: x.f, segs: segsOf(x.body) }));
const total = s => s.segs.reduce((a, x) => a + x.text.length, 0);
const show = (a, b) => {
  console.log(`\n== ${a.f} vs ${b.f}: chars ${total(a)} vs ${total(b)}`);
  let acc = 0, firstDiff = null;
  const n = Math.max(a.segs.length, b.segs.length);
  const rows = [];
  for (let i = 0; i < n; i++) { const x = a.segs[i], y = b.segs[i]; if (!x || !y) { rows.push(`seg ${i}: only in one`); break; } const same = x.text === y.text; acc += x.text.length; if (!same && firstDiff === null) firstDiff = i; if (!x.where.startsWith('tool[') || !same) rows.push(`${String(acc).padStart(7)} ${x.cc ? 'CC' : '  '} ${x.where.padEnd(18)} ${String(x.text.length).padStart(6)} ${same ? 'identical' : 'DIFFERENT'} ${h(x.text)}/${h(y.text)}`); }
  console.log(rows.join('\n'));
  // the environment block: line by line
  const env = (s) => s.segs.find(x => x.where.startsWith('msg[1]'));
  const ea = env(a), eb = env(b);
  if (ea && eb && ea.text !== eb.text) { const la = ea.text.split('\n'), lb = eb.text.split('\n'); const sb = new Set(lb), sa = new Set(la); const onlyA = la.filter(l => !sb.has(l)), onlyB = lb.filter(l => !sa.has(l)); console.log(`env block lines: ${la.length} vs ${lb.length}; only in first: ${onlyA.length}, only in second: ${onlyB.length}`); for (const l of onlyA.slice(0, 12)) console.log('  A-only:', l.slice(0, 140)); for (const l of onlyB.slice(0, 12)) console.log('  B-only:', l.slice(0, 140)); }
};
const pairs = process.argv.slice(3).map(p => p.split(',').map(Number));
for (const [i, j] of pairs) show(S[i], S[j]);
