// Probe: bytes the phone receives through the rig's relay with data saving off and on. Needs `t-phone-e2e.mjs up/link/apk/login/pair` first.
//   node scripts/verify/t-phone-measure.mjs [--seed n] [--modes off,on] [--idle s]
import { log, needRig, sleep } from './phone-rig.mjs';
import { adbTool } from './phone-adb.mjs';
import { open as openPc } from './phone-steps.mjs';
import { dismissHints, dismissOverlays, sendChat, startDesktop } from './phone-scenarios.mjs';

// The project's chat tab: the recent project, then a Claude chat from the launcher when the tab is empty.
async function ensureChat(page) {
  for (let i = 0; i < 40; i++) {
    await dismissOverlays(page); await dismissHints(page);
    const step = await page.ev(`const vis = e => e && e.getClientRects().length > 0;
      if (vis(document.querySelector('textarea[aria-label="메시지 입력"]'))) return 'ok';
      const recent = document.querySelector('button.recent-open'); if (vis(recent)) { recent.click(); return 'project'; }
      const claude = [...document.querySelectorAll('.launchers button')].find(b => vis(b) && b.querySelector('strong')?.textContent.trim() === 'Claude'); if (claude) { claude.click(); return 'launch'; }
      return 'wait';`);
    if (step === 'ok') return;
    await sleep(800);
  }
  throw new Error('채팅 입력창이 나타나지 않았습니다: ' + await page.ev('return document.body.innerText.replace(/\\s+/g, " ").slice(0, 300)'));
}

const argv = process.argv.slice(2), opt = (name, fallback) => { const i = argv.indexOf(name); return i < 0 ? fallback : argv[i + 1]; };
const m = needRig(), adb = adbTool();
const traffic = async () => { const url = new URL(`http://127.0.0.1:${m.ctlPort}/relay`); url.search = new URLSearchParams({ token: m.ctlToken }); return (await (await fetch(url)).json()).traffic['/v1/connect'] ?? { up: 0, down: 0 }; };
const kb = n => (n / 1024).toFixed(1);
const results = [];
// What the page received, by call action or message type (characters of the app's JSON, before the page parses it): installed after each open.
const TAP = `if (!window.__tap) { window.__tap = {}; const n = window.AdeRemoteNative, ids = new Map();
  const add = (k, len) => { const t = window.__tap[k] ??= [0, 0]; t[0]++; t[1] += len; };
  const post = n.postMessage.bind(n); try { n.postMessage = text => { try { const v = JSON.parse(text); if (v.k === 'call') ids.set(v.id, v.action); } catch {} return post(text); }; } catch {}
  n.addEventListener('message', e => { let v; try { v = JSON.parse(e.data); } catch { return; }
    add(v.k === 'result' ? 'call ' + (ids.get(v.id) ?? '?') : v.k === 'message' ? 'msg ' + (/"type":"([^"]+)"/.exec(v.text)?.[1] ?? '?') : v.k, e.data.length); }); }`;
let phone;
async function measure(label, fn) {
  const before = await traffic(); const t0 = Date.now();
  await phone.ev('window.__tap && (window.__tap = {})').catch(() => {});
  await fn();
  const after = await traffic();
  const row = { label, down: after.down - before.down, up: after.up - before.up, ms: Date.now() - t0 };
  results.push(row); log(`${label}: 받음 ${kb(row.down)}KB 보냄 ${kb(row.up)}KB (${row.ms}ms)`);
  const tap = await phone.ev('return window.__tap').catch(() => null);
  if (tap) log('  ' + Object.entries(tap).sort((a, b) => b[1][1] - a[1][1]).slice(0, 8).map(([k, [n, len]]) => `${k} ×${n} ${kb(len)}KB`).join(', '));
}
const turnDone = page => page.waitFor(`!document.querySelector('.chat-send.stop')`, 120000, '턴 끝');
const shows = (page, text, ms = 120000) => page.waitFor(`document.querySelector('.chat-scroll')?.innerText.includes(${JSON.stringify(text)})`, ms, text);

// One heavy turn from the PC's window, finished before the next one (a message sent mid-turn would be a steer).
const turn = async tag => { await sendChat(desktop, `e2e-heavy ${tag}`); await shows(desktop, `정리 ${tag}`); await turnDone(desktop); };
const desktop = await startDesktop(m);
try {
  await ensureChat(desktop);
  const seed = Number(opt('--seed', 10));
  for (let i = 1; i <= seed; i++) await turn(`t${i}`);
  if (seed) log(`대화 ${seed}턴을 쌓았습니다.`);

  phone = await openPc();
  await ensureChat(phone);
  for (const mode of opt('--modes', 'off,on').split(',')) {
    await phone.ev(`localStorage.setItem('ade-data-saver', ${JSON.stringify(mode === 'on' ? '1' : '0')})`);
    await measure(`[${mode}] 채팅 열기(새로 고침)`, async () => {
      await phone.ev('location.reload()').catch(() => {});
      phone.close(); await sleep(1500); phone = await openPc();
      await phone.ev(TAP); await ensureChat(phone); await shows(phone, '정리 '); await sleep(5000);
    });
    log(`  데이터 절약: ${await phone.ev(`return localStorage.getItem('ade-data-saver')`)}`);
    await measure(`[${mode}] 가만히 ${opt('--idle', 60)}초`, () => sleep(Number(opt('--idle', 60)) * 1000));
    const tag = `${mode}${Date.now() % 1000}`;
    await measure(`[${mode}] 보는 채팅에 무거운 턴 2개`, async () => {
      await turn(`${tag}a`); await turn(`${tag}b`);
      await shows(phone, `정리 ${tag}b`); await sleep(3000);
    });
  }
  phone.close();
} finally { await desktop.quit(); }
console.table(results.map(r => ({ 단계: r.label, '받음 KB': kb(r.down), '보냄 KB': kb(r.up) })));
process.exit(0);
