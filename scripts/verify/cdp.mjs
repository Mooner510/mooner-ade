import { readFileSync, writeFileSync } from 'node:fs'; import { WebSocket, S, sleep } from './lib.mjs'; import { join } from 'node:path';
// VERIFY_CDP: the session's Chrome answers on another port than its record says (it outlived a restart that could not read the port).
export const env = () => { const e = JSON.parse(readFileSync(join(S, 'env.json'), 'utf8')); return process.env.VERIFY_CDP ? { ...e, cdp: process.env.VERIFY_CDP } : e; };
// The user keeps working while a test runs: never pull the Chrome window to the front or move it. The one exception is the feedback screen capture
// (getDisplayMedia fails on a hidden page): connect(match, { focus: true }).
const FOCUS = new Set(['Page.bringToFront', 'Target.activateTarget', 'Browser.setWindowBounds']);
// VERIFY_TAB=<이름> (from `session.mjs tab --as <이름>`): only that agent's own tab in the shared Chrome, whatever `match` says, so agents do not drive each other's tab.
export async function connect(match = () => true, { focus = false } = {}) {
  const e = env(); const list = await (await fetch(`${e.cdp}/json/list`)).json();
  const tabs = () => { try { return JSON.parse(readFileSync(join(S, 'tabs.json'), 'utf8')); } catch { return {}; } };
  const mine = process.env.VERIFY_TAB && (tabs()[process.env.VERIFY_TAB]?.targetId ?? process.env.VERIFY_TAB);
  const t = list.find(x => x.type === 'page' && (mine ? x.id === mine : match(x)));
  if (!t) throw new Error(mine ? `VERIFY_TAB=${process.env.VERIFY_TAB} 탭이 없습니다(닫혔으면 session.mjs tab --as ${process.env.VERIFY_TAB}로 다시 엽니다)` : 'no page: ' + JSON.stringify(list.map(x => x.url)));
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  let id = 0; const waiting = new Map(), problems = [];
  ws.on('message', raw => { const m = JSON.parse(raw); if (m.id && waiting.has(m.id)) { const p = waiting.get(m.id); waiting.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') problems.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)); else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push('ERR ' + m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 300)); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { if (FOCUS.has(method) && !focus) return reject(new Error(`${method} 금지: 사용자 창 포커스·위치를 바꾸지 않는다. 피드백 캡쳐만 connect(match, { focus: true }) (docs/TESTING_GUIDE.md 3절)`)); const k = ++id; waiting.set(k, { resolve, reject }); ws.send(JSON.stringify({ id: k, method, params })); setTimeout(() => { if (waiting.has(k)) { waiting.delete(k); reject(new Error('CDP timeout ' + method)); } }, 20000); });
  const dialogs = []; ws.on('message', raw => { const m = JSON.parse(raw); if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params.message); send('Page.handleJavaScriptDialog', { accept: true, promptText: m.params.defaultPrompt ?? '' }).catch(() => {}); } });
  await send('Runtime.enable'); await send('Page.enable');
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(S, 'shots', name + '.png'), Buffer.from(r.data, 'base64')); return name; };
  const key = (k, code, mods = 0, text) => send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers: mods, windowsVirtualKeyCode: k.length === 1 ? k.toUpperCase().charCodeAt(0) : ({ Tab: 9, Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40 })[k] ?? 0, ...(text && { text }) }).then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers: mods }));
  const type = text => send('Input.insertText', { text });
  const click = (x, y) => send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }).then(() => send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }));
  const drag = async (x1, y1, x2, y2) => { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 }); await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 }); for (let i = 1; i <= 6; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + (x2 - x1) * i / 6, y: y1 + (y2 - y1) * i / 6, button: 'left', buttons: 1 }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 }); };
  const waitFor = async (expr, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await ev(`return (${expr})`).catch(() => false); if (v) return v; await sleep(150); } throw new Error('waitFor timeout: ' + expr.slice(0, 120)); };
  // viewport centre of the first element matching selector (+ optional text)
  const centre = (sel, text) => ev(`const els=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e=>${text ? `(e.textContent.includes(${JSON.stringify(text)})||(e.getAttribute('aria-label')||'').includes(${JSON.stringify(text)}))` : 'true'}&&e.getClientRects().length); const e=els[0]; if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2]`);
  // The launch splash (Splash.tsx, 2s after a reload) covers the page and takes the first click to skip itself: wait it out before clicking.
  const clickSel = async (sel, text) => { await ev(`for (let i = 0; i < 40 && document.querySelector('.splash'); i++) await new Promise(r => setTimeout(r, 100)); return 1`).catch(() => {}); const c = await centre(sel, text); if (!c) throw new Error('no element ' + sel + ' ' + (text ?? '')); await click(...c); };
  return { dialogs, send, ev, shot, key, type, click, drag, waitFor, centre, clickSel, problems, ws, close: () => ws.close() };
}
