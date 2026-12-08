// The orchestration screen's dock (7차 시안 입력 영역): the one line above the status line, the status line with the run and cost chips, the cost's split.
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
    import { ChatStatusLine, orchRows } from './ChatStatus';
    import { costChip, costRows, kindCosts, DockLine, itemChip, itemWindow, moreChip, moveWords, receiptOf, ro, sentStep, spendWords } from './orchestration/OrchDock';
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
      moving: receiptOf(sent({ routes: [{ tool: 'send', runner: 'r1' }], moved: { id: 'g2', text: 'm' } }), topics, true),
      moved: receiptOf(sent({ moved: { id: 'g2', text: 'm', mine: true, done: true } }), topics, false),
    };
    export const particles = ['로그인', '결제', '파일', 'API', '「배포」'].map(ro);
    export const words = moveWords('로그인 버튼 고쳐 줘', '결제');
    // The receipt follows the conversation: the message shows up, then the answer and the routes; another message of the user's ends it.
    const steps = [{ from: 'me', text: '로그인 버튼 고쳐 줘' }, { from: 'orch', text: '맡길게요', routes: [{ tool: 'send', runner: 'r1' }] }, { from: 'me', text: '다른 말' }, { from: 'orch', text: '다른 답' }];
    export const followed = steps.reduce((all, step) => [...all, sentStep(all.at(-1), step)], [{ text: '로그인 버튼   고쳐 줘', at: 1, known: [] }]);
    export const notYet = sentStep({ text: '새 말', at: 1, known: [] }, { from: 'orch', text: '예전 답' });
    const move = { text: '로그인 버튼 고쳐 줘', at: 1, known: [], mine: true, routes: [{ tool: 'send', runner: 'r1' }], moved: { id: 'g2', text: words } };
    export const moving = [{ from: 'me', text: words }, { from: 'me', text: words, routes: [{ tool: 'send', runner: 'r2' }] }, { from: 'orch', text: '「결제」로 옮겼어요', routes: [{ tool: 'send', runner: 'r2' }] }].reduce((all, step) => [...all, sentStep(all.at(-1), step)], [move]);
    const line = props => renderToStaticMarkup(<DockLine onOpen={() => {}} onClear={() => {}} onTopic={() => {}} onMove={() => {}} topics={topics} {...props} />);
    export const lines = {
      none: line({ sent: null, last: null, working: false }),
      last: line({ sent: null, last: { from: 'orch', text: '세 대주제로 나눴어요' }, working: false }),
      sent: line({ sent: { text: '로그인 화면의 버튼 색을 바꾸고 결제 흐름도 다시 점검해 주세요 그리고 하나 더', at: 1, known: [] }, last: null, working: true }),
      answered: line({ sent: { text: '짧은 말', at: 1, known: [], mine: true, answer: '지금 셋이 일해요' }, last: null, working: false }),
      to: line({ sent: sent({ answer: '맡길게요', routes: [{ tool: 'send', runner: 'r1' }] }), last: null, working: false }),
      fresh: line({ sent: sent({ known: ['g1'], answer: '새 대주제 「결제」로 시작했어요', routes: [{ tool: 'start', runner: 'r2' }] }), last: null, working: false }),
      moving: line({ sent: sent({ moved: { id: 'g2', text: 'm' } }), last: null, working: true }),
      moved: line({ sent: sent({ moved: { id: 'g2', text: 'm', mine: true, done: true } }), last: null, working: false }),
    };
    export const spend = [spendWords({ lastHour: 0.42, usual: 3, hours: 5 }), spendWords({ lastHour: 0, usual: null, hours: 0 }), spendWords(null)];
    const group = { costUsd: 4.5, ownCostUsd: 1.5, runnersCostUsd: 3, runners: 2, tokens: { input: 1000, output: 500, cacheRead: 9000, cacheCreate: 0 },
      models: [{ agent: 'claude', model: 'claude-opus-5-5', tokens: { input: 1000, output: 500, cacheRead: 9000, cacheCreate: 0 }, costUsd: 4.5 }] };
    const state = { ...emptyState(), agent: 'claude', model: 'claude-opus-5-5', costUsd: 1.5, group };
    export const rows = costRows(group, 1.5, [{ id: 'a', title: '가', cost: 1 }, { id: 'b', title: '나', cost: 2 }, { id: 'c', title: '다', cost: 0 }]);
    export const alone = costRows(undefined, 0.25, []);
    export const kinds = kindCosts(state), none = kindCosts({ ...emptyState() });
    const settings = { ...defaultSettings, chatStatusItems: ['model', 'tokens', 'cost'] };
    export const status = renderToStaticMarkup(<ChatStatusLine settings={settings} context={{ state, share: null }} onSettings={() => {}} onAccount={() => {}} onLimit={() => {}}
      orch={{ lead: <span className="orch-sl-lead">LEAD</span>, cost: now => costChip(now, () => []), more: moreChip, item: itemChip }} />);
    // The windows of the items: what each is, the context's share with its gauge, the tokens by model with the cache in.
    const busy = { ...state, permissionMode: 'default', turns: 12, durationMs: 125000, sessionId: 'abcdef12-3456', contextTokens: 150000, contextWindow: 200000 };
    const html = id => renderToStaticMarkup(<>{itemWindow(id, busy).body}</>);
    export const windows = Object.fromEntries(['model', 'mode', 'context', 'tokens', 'turns', 'duration', 'session'].map(id => [id, { title: itemWindow(id, busy).title, width: itemWindow(id, busy).width, html: html(id) }]));
    export const noWindow = itemWindow('share', busy);
    export const statusRows = orchRows({ state: { ...busy, limitOptions: { cost: true, windows: [] } }, share: null }, true);
    export const noLimit = orchRows({ state: busy, share: null }, true).map(row => row.id);
    export const empty = renderToStaticMarkup(<ChatStatusLine settings={settings} context={{ state: emptyState(), share: null }} only={['share']} onSettings={() => {}} onAccount={() => {}}
      orch={{ lead: <span className="orch-sl-lead">LEAD</span> }} />);
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile, logLevel: 'error' });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document ??= { addEventListener() {} };
  const { last, routed, receipts, particles, words, followed, notYet, moving, lines, spend, rows, alone, kinds, none, status, empty, windows, noWindow, statusRows, noLimit } = require(outfile);

  // The last message: the newest of the user's words or the orchestrator's text, spaces collapsed; a runner's text, a slash command are not it.
  assert.deepEqual(last, [null, { from: 'orch', text: '네, 나눠서 맡길게요' }, { from: 'me', text: '지금 어디까지 했어?' }, { from: 'me', text: '보낸 말' }, { from: 'orch', text: '답' }]);

  // Nothing said yet: no line. The last message opens the conversation. After a send: the receipt, cut at 40 characters, while the orchestrator splits it.
  assert.equal(lines.none, '');
  assert.match(lines.last, /<button[^>]*class="orch-last"[^>]*aria-label="오케스트레이터와의 대화 열기"><span class="lw">오케스트레이터<\/span><span class="lt">세 대주제로 나눴어요<\/span>/);
  assert.match(lines.sent, /class="orch-rcpt"/);
  assert.match(lines.sent, /<span class="rc-k">보냄<\/span><span class="rc-t">“로그인 화면의 버튼 색을 바꾸고 결제 흐름도 다시 점검해 주세요 그리고 …”/);
  assert.match(lines.sent, /맞는 대주제로 나누는 중이에요/);
  // No topic yet: neither 보기 nor 잘못 갔어요 (the mockup's `lastLine`).
  assert.doesNotMatch(lines.sent, />보기<|잘못 갔어요|rc-out/);
  // Answered by itself: the mockup's words and the answer under them, no topic.
  assert.match(lines.answered, /<span class="rc-to">오케스트레이터가 바로 답했어요<\/span>/);
  assert.match(lines.answered, /<span class="rc-out">지금 셋이 일해요<\/span>/);
  assert.doesNotMatch(lines.answered, />보기</);
  // Taken to a topic: its name, 보기 and 잘못 갔어요 (the other topics in a window; the runners without a task are not a topic), no answer line.
  assert.match(lines.to, /<span class="rc-to"><b>→ 「로그인」<\/b>에 전달했어요<\/span>/);
  assert.match(lines.to, /<button type="button" class="ghost">보기<\/button><button[^>]*class="ghost rc-move"[^>]*aria-label="잘못 갔어요">잘못 갔어요<\/button><section[^>]*aria-label="어느 대주제로 옮길까요\?"/);
  assert.doesNotMatch(lines.to, /rc-out/);
  // A topic that was not there at the send: new, with the answer.
  assert.match(lines.fresh, /<b>→ 새 대주제 「결제」<\/b>로 시작했어요/);
  assert.match(lines.fresh, /<span class="rc-out">새 대주제 「결제」로 시작했어요<\/span>/);
  // "잘못 갔어요" said: moving until the orchestrator answers (no second 잘못 갔어요 meanwhile), then moved.
  assert.match(lines.moving, /<b>→ 「결제」<\/b>로 옮기는 중이에요/);
  assert.doesNotMatch(lines.moving, /잘못 갔어요/);
  assert.match(lines.moved, /<b>→ 「결제」<\/b>로 옮겼어요/);
  assert.match(lines.moved, /잘못 갔어요/);

  // The routes of the last message: from the tools' answers (else what was asked), only after it, a failed call not counted.
  assert.deepEqual(routed, { from: 'orch', text: '「로그인」에 맡겼어요', routes: [{ tool: 'send', runner: 'r1', task: 'k1' }, { tool: 'start', runner: 'r2', task: 'k2' }] });
  const receiptKinds = Object.fromEntries(Object.entries(receipts).map(([key, value]) => [key, `${value.kind}:${value.topics.map(topic => topic.id).join(',')}`]));
  assert.deepEqual(receiptKinds, { wait: 'wait:', ask: 'ask:', askWhileWorking: 'wait:', to: 'to:g1', byTask: 'to:g1', two: 'to:g1,g2', fresh: 'new:g2', loose: 'wait:', moving: 'moving:g2', moved: 'moved:g2' });
  assert.deepEqual(particles, ['으로', '로', '로', '로', '로']);
  assert.equal(words, '방금 보낸 “로그인 버튼 고쳐 줘”는 「결제」 일이에요. 「결제」로 옮겨 주세요.');
  assert.deepEqual(followed.map(step => [step.mine ?? false, step.answer ?? '', (step.routes ?? []).length, step.past ?? false]), [[false, '', 0, false], [true, '', 0, false], [true, '맡길게요', 1, false], [true, '맡길게요', 1, true], [true, '맡길게요', 1, true]]);
  assert.equal(notYet.answer, undefined, 'a reply before the message shows up is not its answer');
  assert.deepEqual(moving.map(step => [step.moved.mine ?? false, step.moved.done ?? false, step.routes.length, step.past ?? false]), [[false, false, 1, false], [true, false, 1, false], [true, false, 1, false], [true, true, 1, false]]);

  // The cost window: the last hour and a usual hour, when the PC gives them.
  assert.deepEqual(spend, [{ hour: '+$0.4200', usual: '평소 $3.00 안팎' }, { hour: '+$0.00', usual: null }, null]);

  // The cost's rows: the orchestrator's own, its runners, each topic that spent something (most first), the total.
  assert.deepEqual({ ...rows, topics: rows.topics.map(topic => topic.id) }, { total: 4.5, mine: 1.5, runners: 3, count: 2, topics: ['b', 'a'] });
  assert.deepEqual(alone, { total: 0.25, mine: 0.25, runners: 0, count: 0, topics: [] });
  assert.ok(kinds && Math.abs(kinds.input + kinds.output + kinds.cacheRead + kinds.cacheCreate - 4.5) < 0.01, 'the kinds add up to what the models cost');
  assert.equal(none, null);

  // The status line: the lead chip first, then model and tokens, then the cost chip on the left; the account and the limit on the right. The cost opens its window.
  assert.match(status, /class="statusbar chat-statusbar orch-sline"/);
  const left = status.slice(status.indexOf('status-left'), status.indexOf('status-right'));
  assert.ok(left.indexOf('LEAD') < left.indexOf('chat-stat-model') && left.indexOf('chat-stat-model') < left.indexOf('orch-chip-cost'), left);
  assert.match(left, /<button[^>]*class="stat orch-chip orch-chip-cost"[^>]*popoverTarget="orch-pop-[^"]+"[^>]*aria-label="비용 \$4\.50, 자세히"><span class="orch-chip-k">비용<\/span> <b>\$4\.50<\/b>/);
  assert.match(left, /<section id="orch-pop-[^"]+" popover="auto" class="orch-pop" role="dialog" aria-label="비용"/);
  assert.doesNotMatch(left, /chat-stat-cost/, 'the cost shows once, as its chip');
  const right = status.slice(status.indexOf('status-right'));
  assert.match(right, /chat-stat-share/);
  // ⋯ ends the line and opens the window with every item of it.
  assert.match(right, /<button[^>]*class="stat orch-chip orch-chip-more"[^>]*aria-label="채팅 상태 모두 보기"><span aria-hidden="true">⋯<\/span><\/button><section[^>]*aria-label="채팅 상태"/);
  assert.ok(right.lastIndexOf('orch-chip-more') > right.lastIndexOf('chat-stat-share'));
  // Each item of the line is a chip that opens its window (the model here); the share keeps its own account button.
  assert.match(left, /<button[^>]*class="stat chat-stat chat-stat-model orch-item"[^>]*aria-label="모델 Opus 5\.5, 자세히"><span class="num">Opus 5\.5<\/span><\/button>/);
  // The mockup's words on the line: the context as its share, the tokens with the cache in.
  assert.match(left, /aria-label="컨텍스트 0%, 자세히"><span class="num">컨텍스트 0%<\/span>/);
  assert.match(left, /aria-label="토큰 ↑10k ↓500, 자세히"><span class="num">↑10k ↓500<\/span>/);
  assert.match(left, /<section[^>]*aria-label="모델"/);
  // The windows: the mockup's titles, widths and notes.
  assert.deepEqual(Object.fromEntries(Object.entries(windows).map(([id, value]) => [id, `${value.title}/${value.width}`])),
    { model: '모델/300', mode: '권한 모드/300', context: '컨텍스트/320', tokens: '토큰/460', turns: '턴/300', duration: '소요 시간/300', session: '세션/300' });
  assert.match(windows.model.html, /<p class="orch-pop-big"><b>Opus 5\.5<\/b><\/p><p class="orch-pop-note">오케스트레이터가 쓰는 모델이에요\. 러너는 일마다 다른 모델을 써요\.<\/p>/);
  assert.match(windows.turns.html, /<b>12턴<\/b>.*이 대화에서 주고받은 횟수예요\./);
  assert.match(windows.session.html, /<b><span class="mono">abcdef12-3456<\/span><\/b>.*문제를 알릴 때 이 번호를 같이 주면 찾기 쉬워요\./);
  assert.match(windows.context.html, /<b>75%<\/b> <span>150K \/ 200K<\/span>.*class="orch-bar orch-gauge" data-tone="warn"><i style="width:75%"><\/i>.*가득 차기 전에 자동으로 줄여요\./i);
  assert.match(windows.tokens.html, /<b>↑ 10K ↓ 500<\/b> <span>입력 · 출력 \(캐시 포함\)<\/span>/i);
  assert.match(windows.tokens.html, /<th scope="col">모델<\/th><th scope="col" class="r">입력<\/th><th scope="col" class="r">출력<\/th><th scope="col" class="r">캐시 읽기<\/th><th scope="col" class="r">캐시 쓰기<\/th><th scope="col" class="r">합계<\/th>/);
  assert.match(windows.tokens.html, /<tr class="tot"><th scope="row">합계<\/th>/);
  assert.match(windows.tokens.html, /오케스트레이터 토큰에는 하위 러너의 토큰이 들어 있어요\./);
  assert.equal(noWindow, null, 'the usage keeps its own window');
  // ⋯'s rows: every item, the context as its share, the tokens with the cache in, the limit once the chat could be limited.
  assert.deepEqual(statusRows.map(row => `${row.id}=${row.value}`).filter(row => /^(context|tokens|limit|turns)=/.test(row)), ['context=75%', 'tokens=↑10k ↓500', 'limit=없음', 'turns=12턴']);
  assert.ok(!noLimit.includes('limit'), noLimit.join());
  // A conversation with nothing in it yet keeps the same line (the run chip's place is there).
  assert.match(empty, /orch-sline/);
  assert.match(empty, /LEAD/);
  delete globalThis.innerWidth; delete globalThis.innerHeight;
});
