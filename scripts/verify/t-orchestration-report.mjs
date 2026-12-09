// The reports of the orchestration mode (docs/ORCHESTRATOR.md, "보고서"): a task's reports in its detail, each kind of block drawn with the
// chat's own parts (Markdown, a picture, numbers, a ```ui spec, a sandboxed fragment, a diff), a running app shown live, and what a click in
// a report does (a form fills the orchestrator's composer, a link asks first).
// The shared session has no built-in plugins, so no agent can call report_publish in it: a task and its reports are written into the
// orchestrator's folder as reports.js keeps them and the session's server is restarted to read them. The "running app" is a small server of the
// driver's own; it also records what the browser sent it, which is how the test knows ADE's session cookie never reached it.
// It leaves the session as it found it: its orchestrator is deleted, the mode and the dev folder setting are put back.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-report.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
// A covered Chrome window takes no pointer input after a reload; this makes the page count as shown without bringing the window to the front.
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `(e.textContent.includes(${JSON.stringify(words)}) || (e.getAttribute('aria-label') ?? '').includes(${JSON.stringify(words)}))` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 150)); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(400); return true;
};
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
// A picture of the driver's own: a 320x180 gradient, written as a PNG.
function png(width, height) {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([40 + Math.round(x / width * 160), 90 + Math.round(y / height * 120), 200, 255], y * (width * 4 + 1) + 1 + x * 4);
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// The "running app": it says what it is and remembers what each request carried.
const seen = [];
const app = createServer((request, response) => { seen.push({ url: request.url, cookie: request.headers.cookie ?? '' }); response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end('<!doctype html><title>샘플 앱</title><body style="font:16px sans-serif;padding:24px"><h1>샘플 앱</h1><p>로그인 버튼 간격 8px</p><button>로그인</button>'); });
await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
const APP = `http://127.0.0.1:${app.address().port}/login`;

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const name = `보고서 ${Date.now().toString(36)}`, made = [], T1 = randomUUID(), R1 = randomUUID(), R2 = randomUUID(), now = Date.now();
try {
  await sleep(800); await expand();
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [e.repo] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  // ---- a task with two reports, as reports.js keeps them ----
  const folder = join(e.data, 'orchestration', 'o', orch.id), reportFile = (id, ...rest) => join(folder, 'reports', id, ...rest);
  mkdirSync(reportFile(R1, 'assets'), { recursive: true }); mkdirSync(reportFile(R2), { recursive: true });
  writeFileSync(reportFile(R1, 'assets', 'aaaaaaaaaaaa.png'), png(320, 180));
  writeFileSync(reportFile(R1, 'assets', 'bbbbbbbbbbbb.a.txt'), 'gap: 4px;\ncolor: red;\n'); writeFileSync(reportFile(R1, 'assets', 'bbbbbbbbbbbb.b.txt'), 'gap: 8px;\ncolor: red;\nalign-items: center;\n');
  const first = { id: R1, orchId: orch.id, taskId: T1, title: '로그인 버튼 정렬 결과', by: { kind: 'orchestrator' }, createdAt: now, updatedAt: now + 10, blocks: [
    { type: 'text', text: '간격을 **8px**로 맞췄습니다. 자세한 설명은 [문서](https://example.com/docs)에 있습니다.' },
    { type: 'media', kind: 'image', asset: 'aaaaaaaaaaaa.png', name: 'shot.png', alt: '고친 화면' },
    { type: 'metrics', items: [{ label: '테스트', value: '42', sub: '전부 통과', tone: 'ok' }, { label: '빌드 시간', value: '1.2s' }] },
    { type: 'ui', code: JSON.stringify([['steps', ['원인 찾기', 'done'], ['간격 고치기', 'done', 'gap을 8px로'], ['배포', 'todo']], ['form', '다음 단계', '', ['radio', 'next', '다음에 할 일', '배포한다', '더 고친다']]]) },
    { type: 'html', html: '<div class="card"><button class="primary" id="b">눌러 보기</button></div>' },
    { type: 'diff', path: 'src/login.css', original: 'bbbbbbbbbbbb.a.txt', modified: 'bbbbbbbbbbbb.b.txt', added: 2, removed: 1 },
    { type: 'app', url: APP, title: '로그인 화면' }] };
  const second = { id: R2, orchId: orch.id, taskId: T1, title: '러너가 남긴 기록', by: { kind: 'runner', id: 'gone-runner', title: '정렬 러너' }, createdAt: now, updatedAt: now + 5, blocks: [{ type: 'text', text: '러너의 요약입니다.' }] };
  writeFileSync(reportFile(R1, 'report.json'), JSON.stringify(first)); writeFileSync(reportFile(R2, 'report.json'), JSON.stringify(second));
  const head = report => ({ id: report.id, taskId: report.taskId, title: report.title, by: report.by, createdAt: report.createdAt, updatedAt: report.updatedAt, blocks: report.blocks.length });
  writeFileSync(join(folder, 'ledger.json'), JSON.stringify({ rev: 0, asks: [], runners: [], reports: [head(second), head(first)],
    tasks: [{ id: T1, title: '로그인 버튼 정렬', status: 'done', steps: [{ text: '간격 고치기', state: 'done' }], runnerIds: [], reportIds: [R2, R1], summary: '간격을 맞추고 배포 전 확인까지 마쳤습니다.', createdAt: now, updatedAt: now, closedAt: now }] }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart'], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.reports?.length === 2 ? board : null; }, 60000);
  check('S1 the board carries one line per report', seeded?.reports.map(item => [item.title, item.blocks]), [['러너가 남긴 기록', 1], ['로그인 버튼 정렬 결과', 7]]);
  check('S2 the page that frames an app refuses ADE itself and anything that is not this computer', await c.ev(`const get = async url => (await fetch('/orch-app-frame.html?' + new URLSearchParams({ url }))).status; return [await get(location.origin + '/'), await get('https://example.com/'), await get('http://example.com/'), await get(${JSON.stringify(APP)})]`), [403, 400, 400, 200]);
  check('S3 a picture is served only by the name the report holds', await c.ev(`const get = async asset => (await fetch('/orch-media?' + new URLSearchParams({ orch: ${JSON.stringify(orch.id)}, report: ${JSON.stringify(R1)}, asset }))).status; return [await get('aaaaaaaaaaaa.png'), await get('../report.json'), await get('bbbbbbbbbbbb.a.txt'), await get('cccccccccccc.png')]`), [200, 404, 404, 404]);
  seen.length = 0;
  await c.ev('location.reload(); return 1').catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  // The restarted server makes the page load once more by itself: the switch is pressed until the screen is really there.
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body') || [...document.querySelectorAll('.orch-card h2')].some(e => e.textContent === '오케스트레이션 시작하기')`, 10000);
  if (!await has('.orch:not([hidden]) .orch-body')) { // with none of its own yet the mode shows its first page: started from there as it stands
    await waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300);
    await c.clickSel('.orch-card .primary'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 8000);
  }
  await c.clickSel('.orch-list .folder-head', name);
  // The task opens beside the dashboard: its topic (a live card while its result is new, else under 끝난 대주제), its 작업 tab, its 작업 보기.
  await waitFor(`document.querySelector('.orch:not([hidden]) .tp-board .tp-blk, .orch:not([hidden]) .tp-board .tp-tidy')`, 10000);
  if (!await clickIn('.orch:not([hidden]) .tp-blk .tp-bname', '로그인 버튼 정렬')) { await c.ev(`document.querySelector('.orch:not([hidden]) .tp-tidy').open = true; return 1`); await clickIn('.orch:not([hidden]) .tp-tidy-row', '로그인 버튼 정렬'); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .tp-view')`, 5000); await clickIn('.tp-tabs button', '작업');
  if (await has('.tp-panel .tp-tg-fold[aria-expanded=false]')) await clickIn('.tp-panel .tp-tg-fold');
  await clickIn('.tp-panel .tp-tr button', '작업 보기');

  // ---- the reports of the task ----
  const REPORT = `document.querySelector('.orch:not([hidden]) .orch-detail .orch-report')`;
  check('V1 the task shows its reports: the orchestrator\'s first and open, the runner\'s folded', await waitFor(`${REPORT}?.querySelector('.orch-report-blocks > *')`, 15000) && await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .orch-detail .orch-report')].map(e => [e.querySelector('.orch-report-head strong').textContent, e.querySelector('.orch-report-head small')?.textContent ?? '', e.querySelector('.orch-report-head').getAttribute('aria-expanded')])`),
    [['로그인 버튼 정렬 결과', '', 'true'], ['러너가 남긴 기록', '정렬 러너', 'false']]);
  if (!results.at(-1)) { await c.shot('orchestration-report-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 500)`)); throw new Error('the report is not shown'); }
  check('V2 text is the chat\'s Markdown', await c.ev(`const text = ${REPORT}.querySelector('.orch-report-text'); return [text.querySelector('strong')?.textContent, text.querySelector('a')?.textContent]`), ['8px', '문서']);
  check('V3 the picture comes from the report\'s own copy', await waitFor(`${REPORT}.querySelector('.md-media img')?.naturalWidth === 320`, 10000) && await c.ev(`const img = ${REPORT}.querySelector('.md-media img'); return [img.getAttribute('src').startsWith('/orch-media?'), img.alt]`), [true, '고친 화면']);
  check('V4 numbers and steps are the app\'s own blocks', await c.ev(`const r = ${REPORT}; return [[...r.querySelectorAll('.ui-stat')].map(e => e.querySelector('strong').textContent + '|' + (e.dataset.tone ?? '')), [...r.querySelectorAll('.ui-steps li')].map(e => e.dataset.state)]`), [['42|ok', '1.2s|'], ['done', 'done', 'todo']]);
  check('V5 a fragment runs in the sandboxed frame', await c.ev(`const frame = ${REPORT}.querySelector('iframe.ade-ui'); return [frame?.getAttribute('sandbox'), frame?.getAttribute('src')]`), ['allow-scripts', '/ade-ui-frame.html']);
  check('V6 the diff is drawn from the two texts kept with the report', await waitFor(`${REPORT}.querySelector('.orch-report-diff .chat-diff-count') && ${REPORT}.querySelector('.orch-report-diff :is(.monaco-diff-editor, .monaco-editor)')`, 20000) && await c.ev(`const d = ${REPORT}.querySelector('.orch-report-diff'); return [d.querySelector('.chat-diff-path')?.textContent, d.querySelector('.chat-diff-count')?.textContent, !!d.querySelector('.monaco-diff-editor, .monaco-editor')]`), ['src/login.css', '+2−1', true]);
  await c.ev(`${REPORT}.querySelector('.orch-app')?.scrollIntoView({ block: 'center' }); return 1`);
  const framed = await c.ev(`return 'credentialless' in HTMLIFrameElement.prototype`);
  check('V7 the running app is framed through ADE\'s own page', await c.ev(`const a = ${REPORT}.querySelector('.orch-app'); return [a.querySelector('figcaption b')?.textContent, a.querySelector('figcaption small')?.textContent, a.querySelector('iframe')?.getAttribute('src')?.split('?')[0] ?? null]`), ['로그인 화면', APP.replace('http://', ''), framed ? '/orch-app-frame.html' : null]);
  if (framed) {
    check('V8 the app was really loaded, and ADE\'s session was not sent to it', await until(async () => seen.some(item => item.url === '/login') || null, 10000) && seen.filter(item => item.url === '/login').map(item => item.cookie), ['']);
    const loads = seen.length;
    await clickIn('.orch-app figcaption .icon-btn', '새로고침');
    check('V9 it can be loaded again', Boolean(await until(async () => seen.length > loads || null, 8000)));
  } else console.log('SKIP V8-V9 this browser has no credentialless frames: the block is a link');
  await c.shot('orchestration-report');
  await c.ev(`${REPORT}.querySelector('.orch-report-text').scrollIntoView({ block: 'start' }); return 1`); await sleep(300);
  await c.shot('orchestration-report-top');

  // ---- what a click does ----
  await clickIn('.orch-app figcaption .icon-btn', '브라우저에서 열기');
  check('C1 a link asks before it leaves ADE', await waitFor(`document.querySelector('.quick')?.textContent.includes('외부 링크를 열까요?') && document.querySelector('.quick').textContent.includes(${JSON.stringify(APP)})`, 4000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.quick')`, 3000);
  await clickIn('.orch-report .ui-form .ui-choice', '더 고친다');
  await clickIn('.orch-report .ui-form-actions button', '입력창에 채우기');
  check('C2 a form in a report fills the orchestrator\'s composer', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-talk .orch-chat:not([hidden]) textarea')?.value.includes('더 고친다')`, 5000));
  await c.ev(`const box = document.querySelector('.orch:not([hidden]) .orch-talk .orch-chat:not([hidden]) textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(box, ''); box.dispatchEvent(new Event('input', { bubbles: true })); return 1`);
  await clickIn('.orch-report-head', '러너가 남긴 기록');
  check('C3 another report opens when asked, and is read then', await waitFor(`[...document.querySelectorAll('.orch:not([hidden]) .orch-report')].some(e => e.querySelector('.orch-report-head strong').textContent === '러너가 남긴 기록' && e.querySelector('.orch-report-text')?.textContent === '러너의 요약입니다.')`, 8000));
  await clickIn('.orch-report-head', '로그인 버튼 정렬 결과');
  check('C4 and a report folds away', await waitFor(`!${REPORT}.querySelector('.orch-report-blocks')`, 3000));
} finally {
  app.close();
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1500);
  const after = await call('app/state').catch(() => ({}));
  if (after.settings && (JSON.stringify(after.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || after.settings.appMode !== (before.settings?.appMode ?? 'ade'))) {
    const settings = { ...after.settings, appMode: before.settings?.appMode ?? 'ade' };
    if (before.settings?.orchestration === undefined) delete settings.orchestration; else settings.orchestration = before.settings.orchestration;
    await call('app/state', { state: { openProjects: after.openProjects, activeProjectId: after.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
