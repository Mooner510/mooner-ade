// Orchestrator V1 and V2 (docs/DESK.md "V1에서 전환") in the real window with the fake AI: only one is there at a time, and going to V2 brings over what V1 had open.
// Usage: VERIFY_OUT=<a folder session of its own> node scripts/verify/t-desk-v1.mjs   (it turns the session's built-in V1 on and off: not for tmp/main)
import { readFileSync, writeFileSync } from 'node:fs'; import { join } from 'node:path';
import { connect } from './cdp.mjs';
import { enterDesk } from './desk-steps.mjs';
import { S, check, eq, getResults, ok, sleep, until } from './lib.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const api = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(input)}) }); const v = await r.json(); if (!r.ok) throw new Error(JSON.stringify(v)); return v`);
const plugin = on => c.ev(`await window.adeVerifyPlugins.setBuiltin('orchestrator', ${on}); return 1`);
const seen = () => c.ev(`return { v2: !!document.querySelector('.desk-row'), v1: !!document.querySelector('.mode-switch [aria-label="오케스트레이션"]'), desk: !!document.querySelector('.desk-view:not([hidden])') }`);
const settings = async () => { await c.ev(`document.querySelector('.settings-nav') || document.querySelector('button[aria-label^="설정"]').click(); return 1`); await c.waitFor(`!!document.querySelector('.settings-nav')`); await c.ev(`[...document.querySelectorAll('.settings-nav button')].find(b => /오케스트레이터$/.test(b.textContent.trim())).click(); return 1`); await c.waitFor(`document.querySelectorAll('.desk-in-use').length === 1`, 8000); await sleep(500); };
const press = words => c.ev(`const b = [...document.querySelectorAll('.setting-control button, .sched-confirm button')].findLast(b => b.textContent.trim() === ${JSON.stringify(words)}); if (!b) throw new Error('no button ' + ${JSON.stringify(words)}); b.click(); return 1`);
const tag = Date.now().toString(36).slice(-4), busy = `slow ${tag} 결제 화면`, rest = `로그인 ${tag}`;
const ctl = join(S, 'ctl.json'), before = readFileSync(ctl, 'utf8');

await enterDesk(c);
try {
await plugin(false); await until(async () => (await seen()).v2, 15_000);
await check('V1', 'V2를 쓰는 동안 V1은 없고, V1을 켜면 V2가 사라진다', async () => {
  eq((await seen()).v1, false);
  await api('desk/send', { text: rest }); await until(async () => (await api('desk/state')).requests.find(item => item.text === rest)?.state === 'done', 30_000, 300);
  writeFileSync(ctl, JSON.stringify({ ...JSON.parse(before || '{}'), slowms: 30_000 }));
  await api('desk/send', { text: busy }); await until(async () => (await api('desk/state')).requests.find(item => item.text === busy)?.state === 'working', 30_000, 300);
  await plugin(true); await until(async () => { const now = await seen(); return now.v1 && !now.v2 && !now.desk; }, 15_000); eq((await api('desk/state')).off, true);
});
const chats = (await api('desk/v1'), await c.ev(`return [...document.querySelectorAll('.folder-tab')].length`)); ok(chats >= 2, '두 채팅의 탭');
await check('V2', 'V1에 맡긴 작업이 전환 전에 보인다', async () => {
  // The two chats are handed to V1 (its own hand-over), as work it has open.
  const snap = JSON.parse(readFileSync(join(S, 'data/desk/desk.json'), 'utf8')).requests, at = words => snap.find(item => item.text === words).to;
  const { orchId } = await api('orch/promote', { projectId: at(busy).projectId, chatId: at(busy).chatId });
  await api('orch/promote', { projectId: at(rest).projectId, chatId: at(rest).chatId, orchId });
  await api('orch/rules/set', { op: 'add', text: `main에 바로 푸시하지 않는다 ${tag}` });
  const left = await api('desk/v1'); ok(left.items.some(item => item.working), JSON.stringify(left)); ok(left.rules > 0, '지속 규칙');
  await settings(); await c.shot('v1-settings'); await press('V2로 전환'); await c.waitFor(`!!document.querySelector('.sched-confirm')`); await sleep(400); await c.shot('v1-dialog');
});
await check('V3', '전환하면 V2 화면이 열리고 하던 일이 이어진다', async () => {
  await press('V2로 전환'); await until(async () => { const now = await seen(); return now.v2 && now.desk && !now.v1; }, 20_000);
  const { requests, rules } = await api('desk/state'); ok(requests.some(item => item.v1 && item.state === 'working'), '일하는 작업'); ok(rules.includes(tag), rules);
  await sleep(1200); await c.shot('v2-after'); eq((await api('desk/v1')).items.length, 0);
  await until(async () => (await api('desk/state')).requests.some(item => item.v1 && item.state === 'done' && item.result), 40_000, 500);
});
await check('V4', '설정에서 V1로 돌아가면 V2가 쉬고, 다시 전환할 수 있다', async () => {
  await settings(); await c.shot('v2-settings'); await press('V1로 전환'); await c.waitFor(`!!document.querySelector('.sched-confirm')`); await sleep(300); await c.shot('v2-dialog'); await press('V1로 전환');
  await until(async () => { const now = await seen(); return now.v1 && !now.v2; }, 20_000); await sleep(800); await c.shot('v1-back');
  await settings(); await press('V2로 전환'); await c.waitFor(`!!document.querySelector('.sched-confirm')`); await press('V2로 전환'); await until(async () => (await seen()).desk, 20_000);
});
} finally { writeFileSync(ctl, before); }
if (c.problems.length) console.log(c.problems); c.close(); process.exit(getResults().some(item => !item.ok) ? 1 : 0);
