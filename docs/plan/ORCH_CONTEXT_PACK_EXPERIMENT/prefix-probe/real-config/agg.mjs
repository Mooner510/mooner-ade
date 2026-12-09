import fs from 'node:fs';
const dir = process.argv[2]; const arms = ['base', 'noslash', 'nomcp', 'both'];
const stat = a => { const s = [...a].sort((x, y) => x - y); const m = a.reduce((p, c) => p + c, 0) / a.length; return { n: a.length, mean: Math.round(m * 1000) / 1000, min: s[0], max: s.at(-1) }; };
for (const arm of arms) {
  const rows = fs.readdirSync(dir).filter(d => d.startsWith(arm + '-')).flatMap(d => { try { return JSON.parse(fs.readFileSync(`${dir}/${d}/result.json`, 'utf8')); } catch { return []; } });
  const lead = rows.filter(r => r.i === 1), fol = rows.filter(r => r.i > 1);
  const f = k => stat(fol.map(r => r[k])), total = stat(fol.map(r => r.input + r.read + r.write));
  console.log(arm.padEnd(8), 'runs', lead.length, '| followers', fol.length, '| hit', JSON.stringify(stat(fol.map(r => r.hit))), '| read', JSON.stringify(f('read')), '| write', JSON.stringify(f('write')), '| total', JSON.stringify(total), '| tools', [...new Set(rows.map(r => r.tools))], 'slash', [...new Set(rows.map(r => r.slash))]);
  console.log('   leaders: write', JSON.stringify(stat(lead.map(r => r.write))), 'read', JSON.stringify(stat(lead.map(r => r.read))));
}
