// node analyze.mjs results.jsonl [more.jsonl...]  -> a markdown table of every session's first request (and the sub-requests)
import { readFileSync } from 'node:fs';
const rows = process.argv.slice(2).flatMap(f => readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l)));
const out = ['| 세션 | 요청 | 읽기 | 쓰기 | 일반 입력 | 합계 | 읽기 비율 | 쓰기 TTL |', '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |'];
for (const r of rows) r.requests.forEach((q, i) => {
  const tot = q.input + q.read + q.write;
  out.push(`| ${r.label}${r.fork ? ' (fork)' : ''}${r.resume && !r.fork ? ' (resume)' : ''} | ${i + 1}${q.parent ? ' (sub)' : ''} | ${q.read} | ${q.write} | ${q.input} | ${tot} | ${(100 * q.read / tot).toFixed(0)}% | ${q.w1 ? '1h' : q.w5 ? '5m' : q.write ? '5m?' : '-'} |`);
});
console.log(out.join('\n'));
console.log('\ncost USD', rows.reduce((s, r) => s + (r.costUsd || 0), 0).toFixed(3), 'sessions', rows.length);
