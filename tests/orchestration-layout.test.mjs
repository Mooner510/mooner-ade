// The orchestration screen's layout numbers (docs/ORCHESTRATOR.md): the conversation column's width and the status bar's counts.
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

test('runners are counted as live out of the most allowed, working, resting, and waiting on the user', () => {
  const runner = (state, status, extra = {}) => ({ state, status, ...extra });
  const board = { runners: [runner('live', 'working'), runner('live', 'idle'), runner('live', 'attention'), runner('live', 'idle', { approvals: 1 }), runner('parked', 'idle'), runner('archived', 'idle')] };
  assert.deepEqual(runnerCounts(board, 5), { live: 4, max: 5, working: 1, asking: 2, waiting: 1 });
  assert.deepEqual(runnerCounts(null, 4), { live: 0, max: 4, working: 0, asking: 0, waiting: 0 });
});

test('the board uses the whole width under the floating conversation: no centred reading column, the chat\'s type size', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../apps/web/src/orchestration/orchestration.css', import.meta.url), 'utf8');
  const view = await readFile(new URL('../apps/web/src/orchestration/OrchestrationView.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /--orch-gutter|--orch-read/, 'a wide screen no longer leaves its sides empty');
  assert.doesNotMatch(css, /max-width: (780|960)px/);
  assert.doesNotMatch(css, /--chat-font: 13px/, 'cards and reports follow the chat font size setting');
  assert.match(view, /'--chat-font': `\$\{settings\.chatFontSize\}px`/);
  assert.match(view, /data-float=\{floating \|\| undefined\}/, 'the conversation floats over the board instead of taking a column');
});

// The floating conversation opens as a state of its own: the keyboard focus leaving it (a click on its text moves the focus to the page) must not close it.
test('the floating conversation does not close when its focus is lost, and has a fold button and a height cap', async () => {
  const { readFileSync } = await import('node:fs');
  const view = readFileSync(new URL('../apps/web/src/orchestration/OrchestrationView.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../apps/web/src/orchestration/orchestration.css', import.meta.url), 'utf8');
  assert.doesNotMatch(view, /onBlur=\{[^}]*setFocusIn\(false\)/);
  assert.match(view, /onPointerDownCapture=\{\(\) => setFocusIn\(true\)\}/);
  assert.match(view, /className="orch-talk-fold"/);
  assert.match(css, /\.chat-scroll \{[^\n]*max-height: min\(60vh/);
});
