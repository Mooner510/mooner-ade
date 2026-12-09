// A real orchestrator (Haiku, low) answers a question in words only: the answer is on the board as a finished task with one report (orchestration/autopost.js).
// Usage: VERIFY_OUT=<session> node scripts/verify/t-orchestration-autopost.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json();`);
await c.waitFor(`!!document.querySelector('.mode-switch') || document.body.innerText.length > 20`, 60000);
const folder = join(dirname(e.repo), `autopost-${Date.now().toString(36)}`); mkdirSync(folder);
const orch = await call('orch/create', { title: '답 시험', access: 'manual', projects: [folder], defaults: { model: 'haiku', effort: 'low' } });
console.log('orch', JSON.stringify(orch).slice(0, 300));
const send = async text => { const r = await call('chat/send', { projectId: (await call('orch/state')).homeId, id: orch.chatId, text }); console.log('send', JSON.stringify(r).slice(0, 200)); };
globalThis.orch = orch; globalThis.send = send;
await send(process.env.ASK ?? '한국어로 답해. 리눅스에서 심볼릭 링크와 하드 링크의 차이를 세 문단으로 설명해줘. 도구는 쓰지 마.');
const end = Date.now() + (process.env.WAIT ? Number(process.env.WAIT) : 240000);
const ledgerOf = async () => (await call('orch/board', { id: orch.id }));
let ledger = null;
while (Date.now() < end) { await sleep(4000); ledger = await ledgerOf().catch(() => null); if (ledger?.tasks?.length) break; }
console.log(JSON.stringify({ tasks: ledger?.tasks?.map(t => [t.title, t.status, t.summary]), reports: ledger?.reports?.map(r => [r.title, r.blocks]) }));
console.log('ORCH', orch.id);
