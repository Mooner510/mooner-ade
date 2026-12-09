// The orchestration screen dock: the toast after a send, the conversation button, the status line with the run and cost chips, the cost split.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the dock line, the status line and the cost split', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-orch-dock-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const outfile = join(directory, 'dock.cjs');
  await build({ stdin: { contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import { lastSaid } from './chat-last';
    import { ChatStatusLine } from './ChatStatus';
    import { costChip, costRows, kindCosts, HistoryChip, SentToast, receiptOf, ro, sentStep, spendWords, toastDone } from './orchestration/OrchDock';
    import { defaultSettings } from './Editor';
    import { emptyState } from './chat-model';
    const user = text => ({ kind: 'user', uuid: text, text }), said = (text, sub) => ({ kind: 'assistant', uuid: 'a' + text, sub, blocks: [{ type: 'text', text }] });
    const call = (id, name, input) => ({ kind: 'assistant', uuid: 'c' + id, blocks: [{ type: 'tool_use', id, name, input }] });
    export const last = [
      lastSaid([]),
      lastSaid([user('첫 일'), said('네,   나눠서\\n맡길게요')]),
      lastSaid([said('앞'), user('  지금 어디까지   했어? ')]),
      lastSaid([user('보낸 말'), said('러너 말', true)]),
      lastSaid([said('답'), user('/compact')]),
    ];
    // Where the last message went: the runners the orchestrator started or sent it to after it (their answer names runner and task), not before it.
    export const routed = lastSaid([
      user('예전 말'), call('t0', 'mcp__orchestrator__runner_send', { runner: 'old' }), user('로그인 버튼 고쳐 줘'),
      call('t1', 'mcp__orchestrator__runner_send', { runner: 'r1', message: '...' }), call('t2', 'mcp__orchestrator__runner_start', { new_task: { title: 'x' } }),
      call('t3', 'mcp__orchestrator__runner_amend', { runner: 'r9' }), call('t4', 'mcp__orchestrator__task_list', {}), said('「로그인」에 맡겼어요')
    ], { t0: { content: '{"runner":"old"}', isError: false }, t1: { content: '{"runner":"r1","task":"k1"}', isError: false }, t2: { content: '{"runner":"r2","task":"k2"}', isError: false }, t3: { content: 'failed', isError: true } });
    const topics = [
      { id: 'g1', title: '로그인', subs: [{ task: { id: 'k1' }, runners: [{ id: 'r1' }] }] },
      { id: 'g2', title: '결제', subs: [{ runners: [{ id: 'r2' }] }] },
      { id: '~loose', title: '작업 없는 러너', subs: [{ runners: [{ id: 'r3' }] }] },
    ];
    const sent = (more = {}) => ({ text: '로그인 버튼 고쳐 줘', at: 1, known: ['g1', 'g2'], mine: true, ...more });
    export const receipts = {
      wait: receiptOf(sent(), topics, true),
      ask: receiptOf(sent({ answer: '지금 셋이 일해요' }), topics, false),
      askWhileWorking: receiptOf(sent({ answer: '보는 중' }), topics, true),
      to: receiptOf(sent({ routes: [{ tool: 'send', runner: 'r1' }] }), topics, false),
      byTask: receiptOf(sent({ routes: [{ tool: 'start', task: 'k1' }] }), topics, false),
      two: receiptOf(sent({ routes: [{ tool: 'send', runner: 'r1' }, { tool: 'send', runner: 'r2' }] }), topics, false),
      fresh: receiptOf(sent({ known: ['g1'], routes: [{ tool: 'start', runner: 'r2' }] }), topics, false),
      loose: receiptOf(sent({ routes: [{ tool: 'start', runner: 'r3' }] }), topics, false),
    };
    export const particles = ['로그인', '결제', '파일', 'API', '「배포」'].map(ro);
    // The receipt follows the conversation: the message shows up, then the answer and the routes; another message of the user's ends it.
    const steps = [{ from: 'me', text: '로그인 버튼 고쳐 줘' }, { from: 'orch', text: '맡길게요', routes: [{ tool: 'send', runner: 'r1' }] }, { from: 'me', text: '다른 말' }, { from: 'orch', text: '다른 답' }];
    export const followed = steps.reduce((all, step) => [...all, sentStep(all.at(-1), step)], [{ text: '로그인 버튼   고쳐 줘', at: 1, known: [] }]);
    export const notYet = sentStep({ text: '새 말', at: 1, known: [] }, { from: 'orch', text: '예전 답' });
    const toast = props => renderToStaticMarkup(<SentToast onGone={() => {}} topics={topics} {...props} />);
    export const toasts = {
      none: toast({ sent: null, working: false }),
      sent: toast({ sent: { text: '로그인 화면의 버튼 색을 바꾸고 결제 흐름도 다시 점검해 주세요 그리고 하나 더', at: 1, known: [] }, working: true }),
      answered: toast({ sent: { text: '짧은 말', at: 1, known: [], mine: true, answer: '지금 셋이 일해요' }, working: false }),
      to: toast({ sent: sent({ answer: '맡길게요', routes: [{ tool: 'send', runner: 'r1' }] }), working: false }),
      fresh: toast({ sent: sent({ known: ['g1'], answer: '새 대주제 「결제」로 시작했어요', routes: [{ tool: 'start', runner: 'r2' }] }), working: false }),
      done: ['wait', 'ask', 'to', 'new'].map(kind => toastDone({ kind, topics: [] }, false)),
      doneWhileWorking: toastDone({ kind: 'ask', topics: [] }, true),
    };
    export const chip = renderToStaticMarkup(<HistoryChip open={false} onClick={() => {}} />);
    export const spend = [spendWords({ lastHour: 0.42, usual: 3, hours: 5 }), spendWords({ lastHour: 0, usual: null, hours: 0 }), spendWords(null)];
    const group = { costUsd: 4.5, ownCostUsd: 1.5, runnersCostUsd: 3, runners: 2, tokens: { input: 1000, output: 500, cacheRead: 9000, cacheCreate: 0 },
      models: [{ agent: 'claude', model: 'claude-opus-5-5', tokens: { input: 1000, output: 500, cacheRead: 9000, cacheCreate: 0 }, costUsd: 4.5 }] };
    const state = { ...emptyState(), agent: 'claude', model: 'claude-opus-5-5', costUsd: 1.5, group };
    export const rows = costRows(group, 1.5, [{ id: 'a', title: '가', cost: 1 }, { id: 'b', title: '나', cost: 2 }, { id: 'c', title: '다', cost: 0 }]);
    export const alone = costRows(undefined, 0.25, []);
    export const kinds = kindCosts(state), none = kindCosts({ ...emptyState() });
    const settings = { ...defaultSettings, chatStatusItems: ['model', 'tokens', 'cost'] };
    export const status = renderToStaticMarkup(<ChatStatusLine settings={settings} context={{ state, share: null }} onSettings={() => {}} onAccount={() => {}} onLimit={() => {}}
      orch={{ lead: <span className="orch-sl-lead">LEAD</span>, cost: now => costChip(now, () => []) }} />);
    export const empty = renderToStaticMarkup(<ChatStatusLine settings={settings} context={{ state: emptyState(), share: null }} only={['share']} onSettings={() => {}} onAccount={() => {}}
      orch={{ lead: <span className="orch-sl-lead">LEAD</span> }} />);
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile, logLevel: 'error' });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document ??= { addEventListener() {} };
  const { last, routed, receipts, particles, followed, notYet, toasts, chip, spend, rows, alone, kinds, none, status, empty, windows, noWindow, statusRows, noLimit } = require(outfile);

  // The last message: the newest of the user's words or the orchestrator's text, spaces collapsed; a runner's text, a slash command are not it.
  assert.deepEqual(last, [null, { from: 'orch', text: '네, 나눠서 맡길게요' }, { from: 'me', text: '지금 어디까지 했어?' }, { from: 'me', text: '보낸 말' }, { from: 'orch', text: '답' }]);

  // After a send only a short toast: the message (cut at 40 characters), then where it went. Nothing is shown before a send, and no button, answer line or suggestion.
  assert.equal(toasts.none, '');
  assert.match(toasts.sent, /class="orch-toast"/);
  assert.match(toasts.sent, /<span class="rc-t">“로그인 화면의 버튼 색을 바꾸고 결제 흐름도 다시 점검해 주세요 그리고 …”/);
  assert.match(toasts.sent, /처리 중… 맞는 작업에 나누는 중이에요/);
  assert.doesNotMatch(toasts.sent, /data-done|<button|rc-out|잘못 갔어요/);
  assert.match(toasts.answered, /data-done="true"[^>]*>.*오케스트레이터가 바로 답했어요/);
  assert.match(toasts.to, /<span class="rc-to"><b>→ 「로그인」<[/]b>에 이어서 맡겼어요<[/]span>/);
  assert.match(toasts.fresh, /<b>→ 새 작업 「결제」<[/]b>로 시작했어요/);
  // It goes by itself once the message has been taken; one nothing has answered yet stays until the cap.
  assert.deepEqual(toasts.done, [false, true, true, true]);
  assert.equal(toasts.doneWhileWorking, false);
  // The conversation is one button on the status line.
  assert.match(chip, /<button[^>]*class="stat orch-chip orch-chip-talk"[^>]*aria-label="오케스트레이터와의 대화 열기"[^>]*aria-expanded="false"/);

  // The routes of the last message: from the tools' answers (else what was asked), only after it, a failed call not counted.
  assert.deepEqual(routed, { from: 'orch', text: '「로그인」에 맡겼어요', routes: [{ tool: 'send', runner: 'r1', task: 'k1' }, { tool: 'start', runner: 'r2', task: 'k2' }] });
  const receiptKinds = Object.fromEntries(Object.entries(receipts).map(([key, value]) => [key, `${value.kind}:${value.topics.map(topic => topic.id).join(',')}`]));
  assert.deepEqual(receiptKinds, { wait: 'wait:', ask: 'ask:', askWhileWorking: 'wait:', to: 'to:g1', byTask: 'to:g1', two: 'to:g1,g2', fresh: 'new:g2', loose: 'wait:' });
  assert.deepEqual(particles, ['으로', '로', '로', '로', '로']);
  assert.deepEqual(followed.map(step => [step.mine ?? false, step.answer ?? '', (step.routes ?? []).length, step.past ?? false]), [[false, '', 0, false], [true, '', 0, false], [true, '맡길게요', 1, false], [true, '맡길게요', 1, true], [true, '맡길게요', 1, true]]);
  assert.equal(notYet.answer, undefined, 'a reply before the message shows up is not its answer');

  // The cost window: the last hour and a usual hour, when the PC gives them.
  assert.deepEqual(spend, [{ hour: '+$0.4200', usual: '평소 $3.00 안팎' }, { hour: '+$0.00', usual: null }, null]);

  // The cost's rows: the orchestrator's own, its runners, each topic that spent something (most first), the total.
  assert.deepEqual({ ...rows, topics: rows.topics.map(topic => topic.id) }, { total: 4.5, mine: 1.5, runners: 3, count: 2, topics: ['b', 'a'] });
  assert.deepEqual(alone, { total: 0.25, mine: 0.25, runners: 0, count: 0, topics: [] });
  assert.ok(kinds && Math.abs(kinds.input + kinds.output + kinds.cacheRead + kinds.cacheCreate - 4.5) < 0.01, 'the kinds add up to what the models cost');
  assert.equal(none, null);

  // The status line is any chat's (the user's chat status settings pick the items): the lead chip first, then the items, then the cost chip at the end of the left;
  // the account and the limit stay where they are. The cost opens its window.
  assert.match(status, /class="statusbar chat-statusbar"/);
  assert.doesNotMatch(status, /orch-sline|orch-item|orch-chip-more/);
  const left = status.slice(status.indexOf('status-left'), status.indexOf('status-right'));
  assert.ok(left.indexOf('LEAD') < left.indexOf('chat-stat-tokens') && left.indexOf('chat-stat-tokens') < left.indexOf('orch-chip-cost'), left);
  assert.match(left, /<button[^>]*class="stat orch-chip orch-chip-cost"[^>]*popoverTarget="orch-pop-[^"]+"[^>]*aria-label="비용 \$4\.50, 자세히"><span class="orch-chip-k">비용<\/span> <b>\$4\.50<\/b>/);
  assert.match(left, /<section id="orch-pop-[^"]+" popover="auto" class="orch-pop" role="dialog" aria-label="비용"/);
  assert.doesNotMatch(left, /chat-stat-cost/, 'the cost shows once, as its chip');
  assert.match(status, /chat-stat-model/, 'the model item is the ordinary one');
  const right = status.slice(status.indexOf('status-right'));
  assert.match(right, /chat-stat-share/);
  // A conversation with nothing in it yet keeps the same line (the run chip's place is there).
  assert.match(empty, /LEAD/);
  delete globalThis.innerWidth; delete globalThis.innerHeight;
});

test('the dock draws no background or suggestion chips of its own', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../apps/web/src/orchestration/orchestration.css', import.meta.url), 'utf8');
  assert.match(css, /.orch-talk { grid-area: dock; min-width: 0; }/);
  assert.doesNotMatch(css, /orch-kc-chip|orch-rcpt|orch-last/);
});

test('the stop button in the orchestrator dock has a filled glyph', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../apps/web/src/orchestration/orchestration.css', import.meta.url), 'utf8');
  assert.match(css, /\.orch-talk \.chat-send\.stop:not\(\.sending\) \.icon \{ font-variation-settings: 'FILL' 1; \}/);
});
