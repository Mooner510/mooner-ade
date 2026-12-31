import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('Codex status bar and details show remaining credits, including credit-only accounts', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-usage-ui-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = await readFile(new URL('../apps/web/src/Workspace.tsx', import.meta.url), 'utf8');
  const outfile = join(directory, 'usage.cjs');
  await build({ stdin: { contents: `
    import { memo, useId } from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { accountSources, barWindows, CodexCreditRow, codexCreditsLabel, CreditRow, defaultAccountDir, defaultUsageMeters, headlinePercent, missingMeters, money, placeAbove, stripWindows, UsageRows, usageHueStyle, usageStatusShort } from './Usage';
    import { accountNameParts, currentWindows, usageAccountView } from './usage-account';
    const Icon = () => null;
    let reading;
    const useUsage = () => ({ usage: reading, loading: false, load: async () => reading });
    ${source.slice(source.indexOf('const usageNames ='), source.indexOf('export const showKeys'))}
    export const render = (credits, windows = [], accountInfo) => {
      reading = { provider: 'codex', windows, codexCredits: credits, plan: 'pro', source: 'api', at: 0, error: null, account: {dir:'', from:'server'} };
      return renderToStaticMarkup(<UsageStat provider="codex" colors={false} projectId="test" active showSession refresh={180} accountInfo={accountInfo} />);
    };
    export const renderStrip = (value, props = {}) => {
      reading = value && { plan: 'pro', source: 'api', at: 0, error: null, account: {dir:'', from:'server'}, ...value };
      return renderToStaticMarkup(<MobileUsageChip provider={value?.provider ?? 'claude'} projectId="test" active refresh={180} sessionOn colors={false} meters={defaultUsageMeters[value?.provider ?? 'claude']} {...props} />);
    };
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src', import.meta.url)) }, bundle: true, external: ['monaco-editor'], platform: 'node', format: 'cjs', jsx: 'automatic', outfile });
  const { render, renderStrip } = require(outfile);
  const credits = { balance: 1234.5, unlimited: false, hasCredits: true };
  const html = render(credits);
  assert.match(html, /<small>크레딧<\/small>1,234.5/);
  assert.match(html, /남은 크레딧<\/span><b>1,234.5/);
  assert.doesNotMatch(html, /₩|\$|월 한도|—/);
  assert.match(render({ ...credits, balance: 0, hasCredits: false }), /<small>크레딧<\/small>0/);
  assert.match(render({ ...credits, balance: null, unlimited: true }), /크레딧<\/small>무제한/);
  assert.match(render({ ...credits, balance: null }), /크레딧<\/small>잔액 있음/);
  assert.equal(render(null), '');
  const windows = [{key:'session', label:'5시간', percent:12, resetsAt:null}];
  assert.match(render(credits, windows), /12%/);
  assert.match(render(credits, windows), /주간 한도는 이 계정에 없어 표시하지 않습니다/);
  assert.doesNotMatch(render(null, windows), /크레딧/);
  // The account is named like the orchestration bar names it: a registered account on the chip and as the detail's title, none on the chip without one.
  const named = render(credits, windows, { id: 'work', kind: 'codex-login', label: '회사', hint: 'me@corp.com' });
  assert.match(named, /<small class="usage-account-name">회사<\/small>/);
  assert.match(named, /<strong>회사<\/strong>/);
  assert.match(named, /회사, ChatGPT/);
  assert.match(named, /me@corp\.com/);
  assert.match(render(credits, windows, { id: 'long', kind: 'token', label: 'me@corp.com (토큰)' }), /usage-account-name">me@corp\.com<\/small><small class="usage-account-mark">토큰</, 'a token is told apart where the name is cut off');
  const bare = render(credits, windows);
  assert.doesNotMatch(bare, /usage-account-name/);
  assert.match(bare, /<strong>Codex 사용량<\/strong>/);
  assert.match(bare, /이 PC의 설정/);
  // The phone's strip: every account-wide reading by name; another account, or one with nothing left on, keeps its one highest number.
  const strip = (...args) => [...renderStrip(...args).matchAll(/m-usage-item ?(\w*)">(?:<small>([^<]*)<\/small>)?<b>([^<]*)<\/b>/g)].map(([, level, label = '', text]) => [label, text, level]);
  const window = (key, label, percent) => ({ key, label, percent, resetsAt: null });
  const claude = { provider: 'claude', windows: [window('session', '5시간', 23), window('weekly', '주간', 83), window('fable', 'Fable', 99)], credit: { used: 3, limit: 20, percent: 96, currency: 'USD' } };
  assert.deepEqual(strip(claude), [['5시간', '23%', ''], ['주간', '83%', 'warn'], ['크레딧', '96%', 'full']]);
  assert.deepEqual(strip(claude, { sessionOn: false }), [['주간', '83%', 'warn'], ['크레딧', '96%', 'full']]);
  assert.deepEqual(strip(claude, { meters: ['weekly'] }), [['주간', '83%', 'warn']]);
  assert.deepEqual(strip({ ...claude, credit: null }, { meters: [] }), [['', '83%', 'warn']]);
  assert.deepEqual(strip(claude, { other: true }), [['', '96%', 'full']]);
  assert.match(strip({ ...claude, credit: { used: 3, limit: null, percent: null, currency: 'USD' } })[2][1], /3$/);
  assert.deepEqual(strip({ provider: 'codex', windows: [window('weekly', '주간', 17)], codexCredits: { balance: 120, unlimited: false, hasCredits: true } }), [['주간', '17%', ''], ['크레딧', '120', '']]);
  assert.equal(renderStrip({ provider: 'claude', windows: [] }), '');
  assert.match(renderStrip(null), /<b>…<\/b>/);
});
