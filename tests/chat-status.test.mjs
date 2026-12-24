import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the chat status line names the chat\'s account, shows its usage and lists accounts to switch to, for Claude and Codex; Grok Build has no account switch', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-chat-status-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'status.cjs');
  await build({ stdin: { contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ChatStatusLine, usageBasis } from './ChatStatus';
    import { defaultSettings } from './Editor';
    import { emptyState } from './chat-model';
    const settings = { ...defaultSettings, chatStatusItems: ['tokens'] };
    const cli = { id: 'l_1', kind: 'claude-login', label: 'me@example.com', hint: 'me@example.com' }, key = { id: 'k_1', kind: 'key', label: '회사 키', hint: '••••••••abcd' };
    const render = (state, share = null) => renderToStaticMarkup(<ChatStatusLine settings={settings} context={{ state, share }} onSettings={() => {}} onAccount={() => {}} />);
    export const plan = render({ ...emptyState(), agent: 'claude', auth: 'login', account: cli });
    export const measured = render({ ...emptyState(), agent: 'claude', auth: 'login', account: cli }, '12.3%p');
    export const api = render({ ...emptyState(), agent: 'claude', auth: 'key', apiKey: true, apiCostUsd: 0.4231, account: key });
    export const busy = render({ ...emptyState(), agent: 'claude', auth: 'key', apiKey: true, status: 'working', account: key });
    export const missing = render({ ...emptyState(), agent: 'claude', auth: 'key', account: { id: 'k_gone', kind: 'missing', label: '삭제된 계정', hint: '' } });
    export const codex = render({ ...emptyState(), agent: 'codex', account: cli }, '19.5%p(5h)');
    export const grok = render({ ...emptyState(), agent: 'grok', account: cli }, '8.2%p');
    export const basis = [usageBasis({ ...emptyState(), apiKey: true }), usageBasis(emptyState()), usageBasis(emptyState(), '12%p')];
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document = { addEventListener() {} };
  const { plan, measured, api, busy, missing, codex, grok, basis } = require(outfile);
  assert.deepEqual(basis, ['API Usage', 'Plan Usage', '12%p']); // the measured share replaces the words
  assert.match(plan, /<button[^>]*usage-basis plan[^>]*popoverTarget/); assert.doesNotMatch(plan, /Plan Usage/); // the account's name is enough: no "Plan Usage" beside it, and the button stays although the item is switched off in the settings
  // The button names the account this chat runs on.
  assert.match(plan, /<span class="usage-account">me@example\.com<\/span>/); assert.match(api, /<span class="usage-account">회사 키<\/span>/);
  assert.match(measured, />12\.3%p</); assert.doesNotMatch(measured, /chat-stat-swap">Plan Usage/);
  assert.match(api, /usage-basis api/); assert.match(api, /<b class="usage-money"[^>]*>\$0\.4231</); assert.doesNotMatch(api, /API Usage <b/); // the key's name says it bills the API
  assert.equal(api.match(/\$0\.4231/g)?.length, 1);
  // The panel lists the accounts (before the list arrives: the chat's own, checked) and offers to add one.
  assert.match(plan, /role="radio" aria-checked="true" class="usage-option plan"/); assert.match(api, /role="radio" aria-checked="true" class="usage-option api"/);
  assert.match(api, /회사 키<small>••••••••abcd, API 키<\/small>/);
  assert.match(plan, /계정 추가/);
  assert.equal(plan.match(/usage-check/g)?.length, 1);
  assert.match(busy, /계정은 응답이 끝난 뒤 바꿀 수 있습니다/);
  // A removed account says so and asks for another; it is never swapped silently.
  assert.match(missing, /usage-basis[^"]*missing/); assert.match(missing, /다른 계정을 고르세요/);
  // Codex switches accounts like Claude does; only Claude has a prompt cache lifetime to pick. Grok Build has no account to switch and no usage share.
  assert.match(codex, /usage-basis plan[^>]*popoverTarget/); assert.match(codex, />19\.5%p\(5h\)</);
  assert.doesNotMatch(grok, /usage-basis/); assert.doesNotMatch(grok, /8\.2%p/);
  for (const other of [codex]) { assert.match(other, /role="radio"/); assert.match(other, /다음 메시지부터 이 채팅만 고른 계정으로 이어집니다/); assert.doesNotMatch(other, /캐시 유지 시간/); }
  assert.match(plan, /캐시 유지 시간/);
  delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document;
});

test('an API key chat shows its money once: the cost item is left to the API Usage item, a CLI login keeps the cost item', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-chat-status-cost-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'status.cjs');
  await build({ stdin: { contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ChatStatusLine } from './ChatStatus';
    import { UsageCard } from './ChatCards';
    import { defaultSettings } from './Editor';
    import { emptyState } from './chat-model';
    const settings = { ...defaultSettings, chatStatusItems: ['cost', 'share'] };
    const render = state => renderToStaticMarkup(<ChatStatusLine settings={settings} context={{ state, share: null }} onSettings={() => {}} onAccount={() => {}} />);
    export const key = render({ ...emptyState(), agent: 'claude', auth: 'key', apiKey: true, costUsd: 0.4231, apiCostUsd: 0.4231 });
    export const login = render({ ...emptyState(), agent: 'claude', auth: 'login', costUsd: 0.4231 });
    export const codexKey = render({ ...emptyState(), agent: 'codex', apiKey: true, costUsd: 0.4231 });
    export const streaming = render({ ...emptyState(), agent: 'claude', costUsd: 0.4231, liveCostUsd: 0.25 });
    export const streamingKey = render({ ...emptyState(), agent: 'claude', apiKey: true, costUsd: 0.4231, apiCostUsd: 2, liveCostUsd: 0.25 });
    const costSessions = { previous: 0.3, session: 0.1231, fresh: true };
    export const cleared = render({ ...emptyState(), agent: 'claude', costUsd: 0.4231, costSessions });
    export const sent = render({ ...emptyState(), agent: 'claude', costUsd: 0.4231, liveCostUsd: 0.25, costSessions: { ...costSessions, fresh: false } });
    export const usage = renderToStaticMarkup(<UsageCard projectId="p" colors={false} showSession={false} snap={{ agent: 'claude',
      at: 0, model: 'Fable', apiKey: true, context: null, tokens: null, share: null, turns: 1, costUsd: 0.4231, liveCostUsd: 0.25 }} />);
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs',
    external: ['monaco-editor', 'monaco-editor/*'], banner: { js: 'const emptyGlob = () => ({});' }, define: { 'import.meta.glob': 'emptyGlob' }, outfile });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document = { addEventListener() {} };
  const { key, login, codexKey, streaming, streamingKey, cleared, sent, usage } = require(outfile);
  assert.equal(key.match(/\$0\.4231/g)?.length, 1, 'API key chat: the dollars appear once (in API Usage)');
  assert.doesNotMatch(key, /chat-stat-cost/);
  assert.match(login, /chat-stat-cost/, 'CLI login keeps the cost item');
  assert.match(codexKey, /chat-stat-cost/, 'only Claude has the API Usage item for its key cost, so other agents keep theirs');
  assert.match(streaming, /≈\$0\.6731/);
  assert.match(streaming, /확정 \$0\.4231/);
  assert.doesNotMatch(streaming, /이전 채팅/, 'nothing was cleared');
  assert.match(cleared, />\$0\.4231</, 'the item keeps showing the total');
  assert.match(cleared, /<span>이전 채팅 \$0\.3000<\/span><span>직전 채팅 \$0\.1231<\/span>/);
  assert.match(sent, /<span>이전 채팅 \$0\.3000<\/span><span>현재 채팅 ≈\$0\.3731<\/span><hr\/>/);
  assert.match(streamingKey, /API Usage.*≈\$2\.25/);
  assert.match(usage, /≈\$0\.6731/);
  delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document;
});
