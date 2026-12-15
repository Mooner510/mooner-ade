// A text field that had the focus gets it back, with its caret and selection, after a window that took it closes (apps/web/src/focus-return.ts):
// the close-chat question (answered by Esc, by 취소, by a click outside), the palette, the settings dialog, and the panels a click on a toolbar button opens.
// Also checks that nothing is stolen: a focus that was moved on purpose (Tab to a button, a focus call while a panel is open) stays.
// Non-destructive: every question is cancelled. Needs the shared session with a Chat pane on screen. Usage: VERIFY_TAB=<name> node scripts/verify/t-focus-return.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const TEXT = 'hello world foo bar baz\nsecond line here';
// The chat box with its text and the caret (or a selection) where the test wants it, and the page's own marker on it.
const setup = (start, end = start, dir = 'forward') => c.ev(`const t = [...document.querySelectorAll('textarea[aria-label="메시지 입력"]')].find(e => e.offsetParent); if (!t) return false; t.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(TEXT)}); t.dispatchEvent(new Event('input', { bubbles: true }));
  t.setSelectionRange(${start}, ${end}, ${JSON.stringify(dir)}); window.__probe = t; return true`);
const where = () => c.ev(`const a = document.activeElement; return { box: a === window.__probe, sel: a && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd, a.selectionDirection] : null }`);
const panel = () => c.ev(`return Boolean(document.querySelector('.quick, dialog[open], [popover]:popover-open:not(#app-tooltip):not(.error-toast):not(.update-countdown):not(.hint-card)'))`);
const clickText = async (selector, text) => { const at = await c.centre(selector, text); if (!at) return false; await c.click(...at); await sleep(500); return true; };
const settle = () => sleep(600);

check('S0 a chat box is on screen', await setup(5), true);

// ---- the close-chat question (the screenshot) ----
for (const [name, close] of [
  ['Esc', async () => c.key('Escape', 'Escape')],
  ['취소 clicked', async () => clickText('.quick [role=option]', '취소')],
  ['a click outside', async () => { await c.click(5, 5); }],
]) {
  await setup(5); await c.key('w', 'KeyW', 4); await sleep(700);
  const asked = await c.ev(`return document.querySelector('.quick .quick-message, .quick .quick-title')?.textContent ?? null`);
  if (name === 'Esc') check('Q0 ⌘W asks "이 채팅을 닫을까요?"', asked, '이 채팅을 닫을까요?');
  await close(); await settle();
  check(`Q ${name}: the question is gone and the caret is back in the chat box at 5`, [await panel(), await where()], [false, { box: true, sel: [5, 5, 'forward'] }]);
}
// A selection comes back too, not just a caret.
await setup(6, 11, 'backward'); await c.key('w', 'KeyW', 4); await sleep(700); await c.key('Escape', 'Escape'); await settle();
check('Q selection (6-11, backward) comes back', await where(), { box: true, sel: [6, 11, 'backward'] });
// The caret on the second line.
await setup(30); await c.key('w', 'KeyW', 4); await sleep(700); await clickText('.quick [role=option]', '취소');
check('Q caret on the second line comes back', await where(), { box: true, sel: [30, 30, 'forward'] });

// ---- the palette and the settings dialog ----
await setup(8); await c.key('p', 'KeyP', 12); await sleep(700);
check('P0 the palette is open', await c.ev(`return Boolean(document.querySelector('.quick input'))`), true);
await c.type('zzz'); await c.key('Escape', 'Escape'); await settle();
check('P Esc after typing in the palette: back at 8', [await panel(), await where()], [false, { box: true, sel: [8, 8, 'forward'] }]);
await setup(8); await c.key(',', 'Comma', 4); await sleep(900);
check('G0 settings open (a modal dialog)', await c.ev(`return Boolean(document.querySelector('dialog[open]'))`), true);
await c.key('Escape', 'Escape'); await sleep(900);
check('G Esc closes settings and the caret is back at 8', [await panel(), await where()], [false, { box: true, sel: [8, 8, 'forward'] }]);

// ---- panels opened by a click on a toolbar button (the click takes the focus onto the button first) ----
await setup(10);
check('B0 the context ring opens its panel by a real click', await clickText('button.chat-ring'), true);
check('B1 the panel is open', await panel(), true);
await c.key('Escape', 'Escape'); await settle();
check('B Esc: the panel is gone and the caret is back at 10', [await panel(), await where()], [false, { box: true, sel: [10, 10, 'forward'] }]);
await setup(10); await clickText('button.chat-ring'); await c.click(5, 5); await settle();
check('B a click on the page closes the panel: caret back at 10', [await panel(), await where()], [false, { box: true, sel: [10, 10, 'forward'] }]);
await setup(10); await clickText('button[aria-label="분할"]');
check('B2 the split menu is open', await panel(), true);
await c.key('Escape', 'Escape'); await settle();
check('B split menu closed by Esc: caret back at 10', [await panel(), await where()], [false, { box: true, sel: [10, 10, 'forward'] }]);

// The model list: choosing the model that is already chosen changes nothing, and the caret is back in the chat box (Esc does the same).
await setup(7); await clickText('summary[aria-label="모델"]');
check('M1 the model list is open', await c.ev(`return Boolean(document.querySelector('[role=listbox][aria-label="모델"]:popover-open'))`), true);
await clickText('[role=listbox][aria-label="모델"] [role=option][aria-selected=true]');
check('M choosing the current model: caret back at 7', await where(), { box: true, sel: [7, 7, 'forward'] });
await setup(7); await clickText('summary[aria-label="모델"]'); await c.key('Escape', 'Escape'); await settle();
check('M Esc from the model list: caret back at 7', await where(), { box: true, sel: [7, 7, 'forward'] });

// ---- nothing is stolen ----
// A key moved the focus (Tab) to another control on purpose: the palette puts it back there, not in the chat box.
await setup(10); await c.key('Tab', 'Tab'); await sleep(200);
const tabbed = await c.ev(`const a = document.activeElement; window.__tab = a; return a !== window.__probe && a !== document.body`);
await c.key('p', 'KeyP', 12); await sleep(700); await c.key('Escape', 'Escape'); await settle();
check('N1 Tab to a control, palette, Esc: the control keeps the focus', [tabbed, await c.ev(`return document.activeElement === window.__tab`)], [true, true]);
// A focus call while a panel is open (the app moving the focus itself) is left alone when the panel closes.
await setup(10); await clickText('button.chat-ring');
await c.ev(`const other = [...document.querySelectorAll('button[aria-label="분할"]')].find(e => e.offsetParent); window.__other = other; other.focus(); return 1`);
await c.key('Escape', 'Escape'); await settle();
check('N2 a focus put elsewhere on purpose while a panel was open stays', await c.ev(`return document.activeElement === window.__other`), true);
// A click on another place that takes the focus, while no window is open, is not touched.
await setup(10); await c.click(5, 5); await sleep(300);
check('N3 no window involved: a click on the page leaves the focus alone (not forced back to the chat box)', await c.ev(`return document.activeElement !== window.__probe`), true);

// leave the chat box empty, as it was found
await c.ev(`const t = window.__probe; if (t) { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); } return 1`);
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
if (c.problems.length) console.log('page problems:', c.problems.slice(0, 5));
c.close();
process.exit(results.every(Boolean) ? 0 : 1);
