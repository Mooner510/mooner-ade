// Cost model v2: structure measured in docs/plan/ORCH_CONTEXT_PACK_EXPERIMENT (Claude Code 2.1.337, Haiku 5.5 runs; token counts do not depend on the model).
// Prices: Sonnet 5.5 list ($/MTok): in 2, out 10, cache write 1h 4 / 5m 2.5, cache read 0.10.
const P = { out: 10, w1: 4, w5: 2.5, rd: 0.10 }, M = 1e6;
const G = 19600, FOLDER = 3400, E = 12300;            // measured: shared by all sessions / system part tied to the folder / session-specific environment message
const F = G + FOLDER + E;                              // 35.3k bare CLI prefix (this config)
const ROLE = 3000, PACK = 10000, BRIEF = 1500;         // ADE role text, pack (L1-L4), task brief
const R = 8, OUT = 600;
const first = 40000, delta = 12000, reread = 6000;
// one input: first request has `hit` tokens read (rest of ctxBefore written, if not all warm); later requests read the growing context
function perInput({ ctxBefore, hit, newTokens, w }) {
  let cost = (hit * P.rd + (ctxBefore - hit) * w) / M;
  const grow = newTokens / R; let ctx = ctxBefore;
  for (let r = 0; r < R; r++) { if (r > 0) cost += ctx * P.rd / M; cost += grow * w / M; ctx += grow; }
  return cost + R * OUT * P.out / M;
}
// fresh session first-request size and hit by variant (hot = the shared entries are alive, cold = nothing alive but the account-wide global part G)
function fresh(variant, hot, w) {
  const T = F + ROLE + PACK + BRIEF;
  let hit;
  if (variant === 'today') hit = G;                                     // busTag inside the system text: only tools + static system match (p3, p4)
  else if (variant === 'tag-out') hit = hot ? G + FOLDER + ROLE + PACK : G;   // tag moved to the first message (p5): system part + pack match, environment message rewritten
  else if (variant === 'fork') hit = hot ? T - 400 : G;                 // 2nd and later forks of a warm reference (r1, r3): 99%
  return perInput({ ctxBefore: T, hit, newTokens: delta + reread, w });
}
function longSession(coldGap, w) { // 6 inputs, one session; cold = the cache expired between inputs
  let ctx = F + ROLE + BRIEF, sum = 0;
  for (let k = 1; k <= 6; k++) { const add = k === 1 ? first : delta; sum += perInput({ ctxBefore: ctx, hit: k > 1 && coldGap ? G : ctx, newTokens: add, w }); ctx += add; }
  return sum;
}
const rows = [];
for (const [reg, hot, w] of [['구독 1시간 · 입력 간격 짧음(따뜻)', true, P.w1], ['구독 1시간 · 입력 간격 2시간(식음)', false, P.w1], ['API 키 5분 · 5분 안', true, P.w5], ['API 키 5분 · 10분 이상(식음)', false, P.w5]]) {
  const L = longSession(!hot, w);
  // first input of the topic is the same research session in every variant, so only inputs 2..6 are new sessions
  const firstInput = perInput({ ctxBefore: F + ROLE + BRIEF, hit: F + ROLE + BRIEF, newTokens: first, w });
  const out = { reg, long: +L.toFixed(2) };
  for (const v of ['today', 'tag-out']) { const f = firstInput + 5 * fresh(v, hot, w); out[v] = `${f.toFixed(2)} (${(f / L).toFixed(2)}배)`; }
  // fork: one reference session (a minimal request that writes the whole prefix), the first fork behaves like a tag-out session (r1), forks 2..5 read 99%. Cold: every session starts from nothing but G, the reference is rebuilt each time.
  const T = F + ROLE + PACK + BRIEF, refCreate = ((T - G) * w + G * P.rd) / M;
  const forkTotal = firstInput + refCreate + (hot ? fresh('tag-out', true, w) + 4 * fresh('fork', true, w) : 5 * fresh('today', false, w));
  out.fork = `${forkTotal.toFixed(2)} (${(forkTotal / L).toFixed(2)}배)`;
  rows.push(out);
}
console.table(rows);
// break-even: context of a long WARM session above which a fresh session of the given variant is cheaper for one input
for (const v of ['today', 'tag-out', 'fork']) {
  const f = fresh(v, true, P.w1); let C = 30000; while (C < 900000 && perInput({ ctxBefore: C, hit: C, newTokens: delta, w: P.w1 }) < f) C += 1000;
  const fc = fresh(v, false, P.w1); let D = 30000; while (D < 900000 && perInput({ ctxBefore: D, hit: G, newTokens: delta, w: P.w1 }) < fc) D += 1000;
  console.log(v.padEnd(8), 'fresh/input hot $' + f.toFixed(3), 'cold $' + fc.toFixed(3), '| long-session context where fresh wins: warm >', C, 'tokens, cold >', D, 'tokens');
}
// continuing an idle runner (--resume): the first resume rewrites E, the second reads everything (q5)
const cont1 = perInput({ ctxBefore: 60000, hit: 60000 - E, newTokens: delta, w: P.w1 }), cont2 = perInput({ ctxBefore: 60000, hit: 60000, newTokens: delta, w: P.w1 });
console.log('continue a 60k session: first resume $' + cont1.toFixed(3), 'later resumes $' + cont2.toFixed(3), 'extra for the first = $' + (cont1 - cont2).toFixed(3));
// orchestrator: 20 triggers, long chat 45k start +6k per trigger, compaction at 150k to 55k; thin = new session per trigger with prefix F + 4k role + 2k L1o + 3k state
function orch(hot, w, variant) {
  let ctx = 45000, long = 0, thin = 0;
  const T = F + 4000 + 2000 + 3000 + 1500;
  for (let t = 0; t < 20; t++) {
    long += perInput({ ctxBefore: ctx, hit: hot ? ctx : G, newTokens: 6000, w }); ctx += 6000; if (ctx > 150000) ctx = 55000;
    const hit = variant === 'today' ? G : variant === 'tag-out' ? (hot ? G + FOLDER + 6000 : G) : (hot ? T - 400 : G);
    thin += perInput({ ctxBefore: T, hit, newTokens: 6000, w });
  }
  return `${long.toFixed(2)} → ${thin.toFixed(2)} (${(thin / long).toFixed(2)}배)`;
}
for (const v of ['today', 'tag-out', 'fork']) console.log('orchestrator 20 triggers', v.padEnd(8), '구독 따뜻', orch(true, P.w1, v), '| 식음', orch(false, P.w1, v), '| API 따뜻', orch(true, P.w5, v), '| API 식음', orch(false, P.w5, v));
// trimmed environment (--disable-slash-commands --strict-mcp-config, s4): bare prefix 42.0k, only 2.2k rewritten per new session
{
  const Tt = 41965 + ROLE + PACK + BRIEF;
  for (const [reg, w] of [['구독 따뜻', P.w1], ['API 따뜻', P.w5]]) {
    const f = perInput({ ctxBefore: Tt, hit: Tt - 2200 - BRIEF, newTokens: delta + reread, w });
    const firstInput = perInput({ ctxBefore: 41965 + ROLE + BRIEF, hit: 41965 + ROLE + BRIEF, newTokens: first, w });
    let ctx = 41965 + ROLE + BRIEF, L = 0; for (let k = 1; k <= 6; k++) { const add = k === 1 ? first : delta; L += perInput({ ctxBefore: ctx, hit: ctx, newTokens: add, w }); ctx += add; }
    const tot = firstInput + 5 * f; console.log('trimmed + tag-out', reg, 'fresh/input $' + f.toFixed(3), 'total', tot.toFixed(2), 'vs long', L.toFixed(2), (tot / L).toFixed(2) + '배');
  }
}
