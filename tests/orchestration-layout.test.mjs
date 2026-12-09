// The orchestration screen's layout (docs/ORCHESTRATOR.md): the conversation column's width, the runner counts, the board above the dock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_WIDTH, DETAIL_MIN, chatWidthCss, clampChatWidth, normalizeChatWidth } from '../apps/web/src/orchestration/split.ts';
import { chipWindows, runnerCounts } from '../apps/web/src/orchestration/status-model.ts';

test('a saved chat width is a whole number inside the range, else the default', () => {
  assert.equal(normalizeChatWidth(undefined), CHAT_WIDTH.fallback);
  assert.equal(normalizeChatWidth('500'), CHAT_WIDTH.fallback);
  assert.equal(normalizeChatWidth(NaN), CHAT_WIDTH.fallback);
  assert.equal(normalizeChatWidth(10), CHAT_WIDTH.min);
  assert.equal(normalizeChatWidth(99999), CHAT_WIDTH.max);
  assert.equal(normalizeChatWidth(512.4), 512);
  // Nothing dragged is 0: the column takes its share of the screen. 440 was the old fixed default and is read as nothing dragged.
  assert.equal(CHAT_WIDTH.fallback, 0);
  assert.equal(normalizeChatWidth(0), 0);
  assert.equal(normalizeChatWidth(440), 0);
  assert.equal(chatWidthCss(0), `${CHAT_WIDTH.share}%`);
  assert.equal(chatWidthCss(512), '512px');
});

test('a drag keeps the conversation and the task at their minimum widths', () => {
  assert.equal(clampChatWidth(100, 1400), CHAT_WIDTH.min);
  assert.equal(clampChatWidth(600, 1400), 600);
  // Wide enough for the conversation, not for 360px of task beside a wider one.
  assert.equal(clampChatWidth(900, 1000), 1000 - DETAIL_MIN);
  assert.equal(clampChatWidth(5000, 4000), CHAT_WIDTH.max);
  // A body that is not measured yet (0) limits nothing but the range.
  assert.equal(clampChatWidth(700, 0), 700);
  // A body too narrow for both: the conversation keeps its minimum (the screen stacks them there).
  assert.equal(clampChatWidth(500, 500), CHAT_WIDTH.min);
});

test('an account chip shows the plan windows first, else the first two', () => {
  const line = (key, left) => ({ window: key, key, usedPercent: 100 - left, leftPercent: left });
  assert.deepEqual(chipWindows([line('fable', 80), line('weekly', 40), line('session', 60)]).map(item => item.key), ['weekly', 'session']);
  assert.deepEqual(chipWindows([line('auto', 10), line('api', 20), line('total', 30)]).map(item => item.key), ['auto', 'api']);
  assert.deepEqual(chipWindows(undefined), []);
});

test('the places the limit holds: a resting runner holds one unless it reported done; a handed-over chat only while it works', () => {
  const runner = (status, extra = {}) => ({ state: 'live', status, ...extra });
  const board = { runners: [runner('working'), runner('idle'), runner('idle', { report: { status: 'done' } }), runner('idle', { adopted: true }), runner('working', { adopted: true })] };
  assert.equal(runnerCounts(board, 5).held, 3);
});

test('runners are counted as live out of the most allowed, working, resting, and waiting on the user', () => {
  const runner = (state, status, extra = {}) => ({ state, status, ...extra });
  const board = { runners: [runner('live', 'working'), runner('live', 'idle'), runner('live', 'attention'), runner('live', 'idle', { approvals: 1 }), runner('parked', 'idle'), runner('archived', 'idle')] };
  assert.deepEqual(runnerCounts(board, 5), { live: 4, held: 4, max: 5, working: 1, asking: 2, waiting: 1 });
  assert.deepEqual(runnerCounts(null, 4), { live: 0, held: 0, max: 4, working: 0, asking: 0, waiting: 0 });
});

test('the board uses the whole width above the dock: no centred reading column, the chat\'s type size', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../apps/web/src/orchestration/orchestration.css', import.meta.url), 'utf8');
  const view = await readFile(new URL('../apps/web/src/orchestration/OrchestrationView.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /--orch-gutter|--orch-read/, 'a wide screen no longer leaves its sides empty');
  assert.doesNotMatch(css, /max-width: (780|960)px/);
  assert.doesNotMatch(css, /--chat-font: 13px/, 'cards and reports follow the chat font size setting');
  assert.match(view, /'--chat-font': `\$\{settings\.chatFontSize\}px`/);
});

// 7차 시안: the board ends where the dock begins (one row each), the conversation is not on the screen until the one line opens it in a sheet,
// and there is no status bar under the dock or tab between the board and the conversation on a phone.
test('the dock sits under the board and the conversation only opens in a sheet', async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  const view = readFileSync(new URL('../apps/web/src/orchestration/OrchestrationView.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../apps/web/src/orchestration/orchestration.css', import.meta.url), 'utf8');
  assert.match(css, /\.orch-body \{[^\n]*grid-template: "main" minmax\(0, 1fr\) "dock" auto/);
  assert.match(css, /\.orch-talk \{[^\n]*grid-area: dock/);
  assert.doesNotMatch(css, /data-float|data-mpane|data-engaged|orch-mtabs|orch-dock-h/, 'nothing floats over the board');
  assert.match(css, /\.orch-talk \.chat-pane\[data-embed=orchestrator\] \.chat-scroll, [^{]*\{ display: none; \}/, 'the conversation is hidden by default');
  assert.match(css, /\.orch-body\[data-history\] \.orch-talk \.chat-pane\[data-embed=orchestrator\] \.chat-scroll \{ display: block; position: absolute;/);
  assert.match(view, /data-history=\{history \|\| undefined\}/);
  assert.match(view, /<h3>오케스트레이터와의 대화<\/h3>/);
  assert.doesNotMatch(view, /StatusLine'|data-float|data-mpane|orch-mtabs/);
  // The fixed bottom bar (usage per account, as the ADE mode shows) stays under the dock.
  assert.match(view, /<OrchStatusBar orch={current}/);
  assert.match(css, /.orch-status { flex: none;/);
  for (const gone of ['StatusLine.tsx']) assert.equal(existsSync(new URL(`../apps/web/src/orchestration/${gone}`, import.meta.url)), false, gone);
});
