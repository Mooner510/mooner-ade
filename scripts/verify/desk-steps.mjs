// A fresh session shows the welcome screens and then the project picker; the sidebar (and Orchestrator V2's row in it) comes with the first open project.
import { sleep } from './lib.mjs';
export async function enterDesk(c) {
  await c.waitFor(`!!document.querySelector('.desk-row, .mode-switch, .setup, .tour, button.recent-open')`, 20_000); await sleep(800);
  for (let i = 0; i < 14 && await c.ev(`return !!document.querySelector('.setup, .tour, button.recent-open')`); i++) {
    await c.ev(`const named = (box, words) => [...document.querySelectorAll(box + ' button')].find(b => words.test(b.textContent.trim())); (named('.setup', /^건너뛰기$/) ?? named('.tour', /^건너뛰기$/) ?? named('.tour', /^다음/) ?? document.querySelector('button.recent-open'))?.click(); return 1`); await sleep(900);
  }
  await c.waitFor(`!!document.querySelector('.desk-row, .mode-switch')`, 20_000);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '알겠어요')?.click(); return 1`);
}
