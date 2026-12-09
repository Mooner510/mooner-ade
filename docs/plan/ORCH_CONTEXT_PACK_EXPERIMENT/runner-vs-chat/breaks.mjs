// transcripts.mjs --json 결과로 비용이 어디서 나는지 가른다. 상대 단가: 입력 1, 1시간 쓰기 2, 5분 쓰기 1.25, 읽기 0.1.
// 깨짐 = 앞 요청이 쌓은 앞부분의 90%도 못 읽은 요청. 그 요청의 쓰기 비용을 원인별로 센다:
// 모델 바뀜 / 1시간 넘게 쉼 / 5~60분 쉼 / 압축(앞 요청 120k 이상, 새 요청이 그 절반 아래) / 그 밖.
// node breaks.mjs <rvc.json>
import fs from 'node:fs';
const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const wcost = r => r.c1h * 2 + (r.create - r.c1h) * 1.25;
const cost = r => r.input + r.read * 0.1 + wcost(r);
const pct = (a, b) => (100 * a / b).toFixed(1) + '%';
const cats = ['first', 'model', 'gap>1h', 'gap5-60m', 'compact', 'other-break'];
console.log(['role', 'cost units', ...cats, 'rest (reads + new content)', 'counts'].join('\t'));
for (const role of [...new Set(d.sessions.map(s => s.role))].sort()) {
  const c = Object.fromEntries(cats.map(k => [k, 0])); const n = Object.fromEntries(cats.map(k => [k, 0])); let tot = 0;
  for (const s of d.sessions.filter(s => s.role === role)) s.reqs.forEach((r, i) => {
    tot += cost(r);
    let k = null;
    if (i === 0) k = 'first';
    else {
      const p = s.reqs[i - 1]; const ex = p.read + p.create + p.input; const gap = (r.at - p.at) / 60000; const size = r.read + r.create + r.input;
      if (r.read < 0.9 * ex) k = p.model !== r.model ? 'model' : gap > 60 ? 'gap>1h' : gap > 5 ? 'gap5-60m' : (ex > 120e3 && size < ex / 2) ? 'compact' : 'other-break';
    }
    if (k) { c[k] += wcost(r) + r.input; n[k]++; }
  });
  console.log([role, Math.round(tot / 1e3) + 'k', ...cats.map(k => pct(c[k], tot)), pct(tot - cats.reduce((s, k) => s + c[k], 0), tot), cats.map(k => n[k]).join('/')].join('\t'));
}
