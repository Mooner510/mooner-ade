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
    import { ChatStatusLine } from './ChatStatus';
    import { costChip, costRows, kindCosts, DockLine, moreChip } from './orchestration/OrchDock';
    import { defaultSettings } from './Editor';
    import { emptyState } from './chat-model';
    const user = text => ({ kind: 'user', uuid: text, text }), said = (text, sub) => ({ kind: 'assistant', uuid: 'a' + text, sub, blocks: [{ type: 'text', text }] });
    export const last = [
      lastSaid([]),
      lastSaid([user('첫 일'), said('네,   나눠서\\n맡길게요')]),
      lastSaid([said('앞'), user('  지금 어디까지   했어? ')]),
      lastSaid([user('보낸 말'), said('러너 말', true)]),
      lastSaid([said('답'), user('/compact')]),
    ];
    const line = props => renderToStaticMarkup(<DockLine onOpen={() => {}} onClear={() => {}} {...props} />);
    export const lines = {
      none: line({ sent: null, last: null, working: false }),
      last: line({ sent: null, last: { from: 'orch', text: '세 대주제로 나눴어요' }, working: false }),
      sent: line({ sent: { text: '로그인 화면의 버튼 색을 바꾸고 결제 흐름도 다시 점검해 주세요 그리고 하나 더', at: 1 }, last: null, working: true }),
      answered: line({ sent: { text: '짧은 말', at: 1, answer: '「로그인」에 맡겼어요' }, last: null, working: false }),
    };
    const group = { costUsd: 4.5, ownCostUsd: 1.5, runnersCostUsd: 3, runners: 2, tokens: { input: 1000, output: 500, cacheRead: 9000, cacheCreate: 0 },
      models: [{ agent: 'claude', model: 'claude-opus-5-5', tokens: { input: 1000, output: 500, cacheRead: 9000, cacheCreate: 0 }, costUsd: 4.5 }] };
    const state = { ...emptyState(), agent: 'claude', model: 'claude-opus-5-5', costUsd: 1.5, group };
    export const rows = costRows(group, 1.5, [{ id: 'a', title: '가', cost: 1 }, { id: 'b', title: '나', cost: 2 }, { id: 'c', title: '다', cost: 0 }]);
    export const alone = costRows(undefined, 0.25, []);
    export const kinds = kindCosts(state), none = kindCosts({ ...emptyState() });
    const settings = { ...defaultSettings, chatStatusItems: ['model', 'tokens', 'cost'] };
    export const status = renderToStaticMarkup(<ChatStatusLine settings={settings} context={{ state, share: null }} onSettings={() => {}} onAccount={() => {}} onLimit={() => {}}
      orch={{ lead: <span className="orch-sl-lead">LEAD</span>, cost: now => costChip(now, () => []), more: moreChip }} />);
    export const empty = renderToStaticMarkup(<ChatStatusLine settings={settings} context={{ state: emptyState(), share: null }} only={['share']} onSettings={() => {}} onAccount={() => {}}
      orch={{ lead: <span className="orch-sl-lead">LEAD</span> }} />);
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile, logLevel: 'error' });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document ??= { addEventListener() {} };
  const { last, lines, rows, alone, kinds, none, status, empty } = require(outfile);

  // The last message: the newest of the user's words or the orchestrator's text, spaces collapsed; a runner's text, a slash command are not it.
  assert.deepEqual(last, [null, { from: 'orch', text: '네, 나눠서 맡길게요' }, { from: 'me', text: '지금 어디까지 했어?' }, { from: 'me', text: '보낸 말' }, { from: 'orch', text: '답' }]);

  // Nothing said yet: no line. The last message opens the conversation. After a send: the receipt, cut at 40 characters, with its answer once it comes.
  assert.equal(lines.none, '');
  assert.match(lines.last, /<button[^>]*class="orch-last"[^>]*aria-label="오케스트레이터와의 대화 열기"><span class="lw">오케스트레이터<\/span><span class="lt">세 대주제로 나눴어요<\/span>/);
  assert.match(lines.sent, /class="orch-rcpt"/);
  assert.match(lines.sent, /<span class="rc-k">보냄<\/span><span class="rc-t">“로그인 화면의 버튼 색을 바꾸고 결제 흐름도 다시 점검해 주세요 그리고 …”/);
  assert.match(lines.sent, /맞는 대주제로 나누는 중이에요/);
  assert.match(lines.sent, />보기<\/button>/);
  assert.doesNotMatch(lines.sent, /rc-out/);
  assert.match(lines.answered, /가 받았어요/);
  assert.match(lines.answered, /<span class="rc-out">「로그인」에 맡겼어요<\/span>/);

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
  // A conversation with nothing in it yet keeps the same line (the run chip's place is there).
  assert.match(empty, /orch-sline/);
  assert.match(empty, /LEAD/);
  delete globalThis.innerWidth; delete globalThis.innerHeight;
});
