// Moving a stored Command from its editor's "위치" row (docs/SCHEDULER.md "하위 Command"). Leaves the session as it found it.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-sched-move.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const tag = `이동검증 ${Date.now().toString(36)}`, made = [];
const shell = async (name, extra = {}) => { const r = await call('sched/command/upsert', { command: { kind: 'shell', name: `${tag} ${name}`, shell: { source: 'inline', script: 'echo ok' }, once: { concurrent: true }, ...extra } }); made.push(r.command.id); return r.command; };
const parentOf = async id => { const walk = (list, parent) => { for (const item of list) { if (item.id === id) return parent; const found = walk(item.children ?? [], item.id); if (found !== undefined) return found; } return undefined; }; return walk((await call('sched/list')).commands ?? [], null); };
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
try {
  const target = await shell('대상'), mover = await shell('옮길것');
  await c.clickSel('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  await sleep(1200);
  await c.ev(`dispatchEvent(new CustomEvent('ade:sched-edit', { detail: ${JSON.stringify(mover.id)} })); return true`);
  await c.clickSel('dialog.sched-editor .setting-advanced > summary'); // the 위치 row is under 고급 옵션
  await sleep(600);
  check('P1 the editor has a 위치 row', await waitFor(`document.querySelector('dialog.sched-editor details.dropdown summary[aria-label="위치"], dialog.sched-editor details.dropdown[aria-label="위치"] summary')`));
  await c.shot('sched-move-1-editor');
  await c.clickSel('details.dropdown summary[aria-label="위치"], details.dropdown[aria-label="위치"] summary');
  await sleep(250);
  const options = await c.ev(`const box = [...document.querySelectorAll('dialog.sched-editor [role=listbox]')].find(l => l.textContent.includes('맨 위')); return [...(box?.querySelectorAll('[role=option]') ?? [])].map(e => e.textContent.trim().replace(/check$/, ''))`);
  check('P2 top and the other Command are offered, not itself', [options[0], options.some(t => t.includes(`${tag} 대상`)), options.some(t => t.includes(`${tag} 옮길것`))], ['맨 위', true, false]);
  await c.shot('sched-move-2-options');
  await c.clickSel('dialog.sched-editor [role=listbox] [role=option]', `${tag} 대상`);
  await sleep(200);
  await c.clickSel('dialog.sched-editor .sched-editor-foot button.primary', '저장');
  await waitFor(`!document.querySelector('dialog.sched-editor')`);
  await sleep(500);
  check('P3 saving moved it under the target', await parentOf(mover.id), target.id);
  check('P4 the target card shows one sub-command', await waitFor(`[...document.querySelectorAll('.sched-list *')].some(e => e.textContent.trim() === '1')`));
} finally {
  for (const id of made.reverse()) await call('sched/command/delete', { id }).catch(() => {});
  await c.clickSel(`.mode-switch [role=tab][aria-label="${appMode === 'orchestration' ? '오케스트레이션' : appMode === 'scheduler' ? '스케줄러' : 'ADE'}"]`).catch(() => {});
}
console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED');
await c.close?.();
process.exit(results.every(Boolean) ? 0 : 1);
