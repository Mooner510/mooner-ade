import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validAccountRotation, validArtifactAccount } from '../apps/local-server/src/account-rotation.js';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
const directory = await mkdtemp(join(tmpdir(), 'ade-rotation-ui-')); after(() => rm(directory, { recursive: true, force: true }));
const outfile = join(directory, 'ui.cjs');
await build({ stdin: { contents: `
  import { renderToStaticMarkup } from 'react-dom/server';
  import { AccountRotationSettings, RotationMenu } from './AccountRotation';
  import { AccountUsageChip, AccountUsageList } from './AccountUsage';
  import { ChatStatusLine } from './ChatStatus';
  import { LimitWaitCard } from './ChatLimitWait';
  import { defaultSettings } from './Editor';
  import { emptyState } from './chat-model';
  export { applyRotation, moveRotation, rotationRows } from './account-rotation';
  export { heldSteerLabel } from './chat-hints';
  export { defaultSettings };
  export const page = (accounts, settings = {}, defaultId = 'a') => renderToStaticMarkup(<AccountRotationSettings accounts={accounts} defaultId={defaultId} settings={{ ...defaultSettings, ...settings }} set={() => {}} />);
  export const menu = (rotation, { settings = {}, set = () => {}, ...props } = {}) => renderToStaticMarkup(<RotationMenu rotation={rotation} current="a" accounts={null} settings={{ ...defaultSettings, ...settings }} set={set ?? undefined} onRotate={async () => {}} {...props} />);
  export const chip = props => renderToStaticMarkup(<AccountUsageChip projectId="p" active refresh={60} colors showSession {...props} />);
  export const usageList = props => renderToStaticMarkup(<AccountUsageList projectId="p" active refresh={60} colors showSession onReview={() => {}} {...props} />);
  export { currentWindows, readingAge } from './usage-account';
  export const card = wait => renderToStaticMarkup(<LimitWaitCard wait={wait} onToggle={async () => {}} onResume={async () => {}} />);
  export const line = (state, props) => renderToStaticMarkup(<ChatStatusLine settings={defaultSettings} context={{ state: { ...emptyState(), agent: 'claude', account: { id: 'a', kind: 'claude-login', label: 'one', hint: '' }, ...state }, share: null }} onAccount={() => {}} {...props} />);
`, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], loader: { '.css': 'empty' }, outfile });
globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document = { addEventListener() {} };
const { applyRotation, moveRotation, rotationRows, heldSteerLabel, defaultSettings, page, menu, chip, usageList, currentWindows, readingAge, card, line } = require(outfile);
after(() => { delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document; });

const accounts = [{ id: 'k', kind: 'key', label: '회사 키', hint: '' }, { id: 'a', kind: 'claude-login', label: 'one@example.com', hint: '' }, { id: 'b', kind: 'claude-login', label: 'two@example.com', hint: '' }, { id: 't', kind: 'token', label: 'three', hint: '' }, { id: 'e', kind: 'env', label: '환경', hint: '' }];
const ids = rows => rows.map(row => `${row.account.id}${row.use ? '' : '-'}`).join(' ');

test('both are off until the user turns them on, and the server takes the defaults', () => {
  assert.deepEqual([defaultSettings.accountRotation, defaultSettings.artifactAccount], [{ on: false, accounts: [] }, '']);
  assert.ok(validAccountRotation(defaultSettings.accountRotation) && validArtifactAccount(defaultSettings.artifactAccount));
});

test('the list shows the user\'s order first, then the plan accounts that are not in it, switched off', () => {
  assert.equal(ids(rotationRows({ on: true, accounts: [] }, accounts)), 'a- b- t-');
  assert.equal(ids(rotationRows({ on: true, accounts: [{ id: 't' }, { id: 'gone' }, { id: 'k' }, { id: 'b', off: true }] }, accounts)), 't b- a-', 'a removed account and a key are left out');
});

test('an edit keeps every row\'s place and only sends what the server takes', () => {
  const start = { on: true, accounts: [{ id: 'b', session: 80 }, { id: 'gone' }] };
  const off = applyRotation(start, accounts, 'b', { off: true });
  assert.deepEqual(off, { on: true, accounts: [{ id: 'b', session: 80, off: true }, { id: 'a', off: true }, { id: 't', off: true }] });
  const on = applyRotation(applyRotation(off, accounts, 'b', { off: undefined, session: undefined, weekly: 90 }), accounts, 'a', { off: undefined });
  assert.deepEqual(on.accounts, [{ id: 'b', weekly: 90 }, { id: 'a' }, { id: 't', off: true }]);
  const moved = moveRotation(on, accounts, 't', -1); assert.deepEqual(moved.accounts.map(item => item.id), ['b', 't', 'a']);
  assert.equal(moveRotation(moved, accounts, 'b', -1), moved, 'the first one goes no higher'); assert.equal(moveRotation(moved, accounts, 'a', 1), moved);
  for (const value of [off, on, moved]) assert.ok(validAccountRotation(value), JSON.stringify(value));
  assert.deepEqual(start.accounts, [{ id: 'b', session: 80 }, { id: 'gone' }], 'the settings in use are not changed in place');
});

test('the settings page: switches, order, limits and the account of the artifacts', () => {
  const off = page(accounts); assert.match(off, /aria-label="여러 계정 돌려쓰기"(?![^>]*checked)/); assert.equal(off.match(/rotation-item/g).length, 3);
  assert.doesNotMatch(off, /회사 키|환경/, 'an API key and the environment\'s login have no plan to use up');
  const chosen = html => html.match(/aria-selected="true"[^>]*><span class="dd-label">([^<]*)/)?.[1];
  assert.equal(chosen(off), '모으지 않음');
  const on = page(accounts, { accountRotation: { on: true, accounts: [{ id: 'b', session: 80 }, { id: 'a' }] }, artifactAccount: 'a' });
  assert.match(on, /aria-label="two@example\.com 5시간 한도 %"[^>]*value="80"/); assert.match(on, /aria-label="two@example\.com 주간 한도 %"[^>]*value=""/);
  assert.match(on, /aria-label="three 5시간 한도 %"[^>]*disabled/); assert.doesNotMatch(on, /돌려쓰지 않습니다/); assert.equal(chosen(on), 'one@example.com');
  assert.equal(chosen(page(accounts, { artifactAccount: 'gone' })), '모으지 않음', 'a removed account is no choice');
  assert.match(page(accounts, { accountRotation: { on: true, accounts: [{ id: 'b' }] } }), /쓸 수 있는 계정이 1개라 돌려쓰지 않습니다/);
  const signedOut = accounts.map(item => item.id === 'a' ? { ...item, signedOut: true } : item);
  assert.match(page(signedOut, { accountRotation: { on: true, accounts: [{ id: 'b' }, { id: 'a' }] } }), /쓸 수 있는 계정이 1개라/, 'a signed-out account is not used');
  const single = page(accounts.slice(0, 2)); assert.match(single, /2개 이상 있어야/); assert.match(single, /aria-label="여러 계정 돌려쓰기"[^>]*disabled/); assert.match(single, /아티팩트를 모을 계정/);
  assert.doesNotMatch(page([accounts[0]]), /아티팩트를 모을 계정/);
});

const pair = [{ id: 'a', kind: 'claude-login', label: 'one', hint: '' }, { id: 'b', kind: 'claude-login', label: 'two', hint: '' }];
test('a chat\'s account menu has its own switch, only where the server offers it', () => {
  assert.match(menu({ chat: null, on: false, accounts: pair }), /이 채팅에서만 켤 수 있습니다/);
  const mine = menu({ chat: true, on: true, accounts: pair }); assert.match(mine, /checked/); assert.match(mine, /이 채팅만 켰습니다/);
  const all = { settings: { accountRotation: { on: true, accounts: [{ id: 'a' }, { id: 'b' }] } } };
  assert.doesNotMatch(menu({ chat: null, on: true, accounts: pair }, all), /이 채팅만/); assert.match(menu({ chat: false, on: false, accounts: pair }, all), /이 채팅만 껐습니다/);
  assert.match(menu({ chat: null, on: false, accounts: pair.slice(0, 1) }), /disabled/); assert.doesNotMatch(menu({ chat: true, on: true, accounts: pair.slice(0, 1) }), /disabled/, 'it can still be switched off');
  assert.match(menu({ chat: true, on: true, accounts: pair }, { current: 'k' }), /지금 계정은 돌려쓸 계정이 아니어서/);
  const rotation = { chat: null, on: false, accounts: pair };
  assert.match(line({ rotation }, { onRotate: async () => {} }), /usage-rotate/); assert.doesNotMatch(line({ rotation }, {}), /usage-rotate/); assert.doesNotMatch(line({}, { onRotate: async () => {} }), /usage-rotate/);
});

test('the same menu manages the order, the limits and the account of the artifacts', () => {
  const settings = { accountRotation: { on: false, accounts: [{ id: 'b', session: 80 }, { id: 'a' }] }, artifactAccount: 'a' }, on = { chat: true, on: true, accounts: [pair[1], pair[0]] };
  const html = menu(on, { accounts, settings }); assert.deepEqual([...html.matchAll(/<strong>([^<]*)/g)].map(found => found[1]), ['two@example.com', 'one@example.com', 'three'], 'in the order they are used');
  assert.match(html, /aria-label="two@example\.com 5시간 한도 %"[^>]*value="80"/); assert.match(html, /aria-label="one@example\.com 우선순위 올리기"/); assert.match(html, /모든 채팅에 적용됩니다/);
  assert.equal(html.match(/aria-selected="true"[^>]*><span class="dd-label">([^<]*)/)?.[1], 'one@example.com');
  const off = menu({ ...on, chat: null, on: false }, { accounts, settings }); assert.doesNotMatch(off, /rotation-item/, 'no list while it is off'); assert.match(off, /아티팩트를 모을 계정/, 'which is a choice of its own');
  assert.doesNotMatch(menu({ chat: null, on: false, accounts: [] }, { accounts }), /disabled/, 'nothing chosen yet: turning it on starts with every plan account');
  assert.match(menu({ chat: null, on: false, accounts: [] }, { accounts: accounts.slice(0, 2) }), /구독 계정이 2개 이상 있어야 합니다/);
  assert.doesNotMatch(menu(on, { accounts, settings, set: null }), /rotation-item|아티팩트/, 'where the settings cannot be saved only the switch is left');
});

test('the usage of every account: one chip each, the one in use marked', () => {
  const here = chip({ account: pair[0], accounts: pair, current: 'a' }), other = chip({ account: pair[1], accounts: pair, current: 'a' });
  assert.match(here, /data-current/); assert.match(here, /usage-account-name">one</); assert.match(here, /지금 쓰는 계정/); assert.doesNotMatch(other, /data-current|지금 쓰는 계정/); assert.match(other, /usage-account-name">two</);
  const list = usageList({ accounts: pair, current: 'b' }); assert.equal(list.match(/<section/g).length, 2); assert.match(list, /two<\/span><small>지금 쓰는 계정/); assert.doesNotMatch(list, /one<\/span><small>/);
});

test('an old reading says how old it is, and a window that started again since counts from nothing', () => {
  const now = Date.UTC(2026, 11, 28, 12), read = (minutes, more) => readingAge({ windows: [{}], error: '만료', at: now - minutes * 60_000, ...more }, now);
  assert.deepEqual([read(0), read(12), read(59), read(60), read(300), read(3 * 1440)], ['1분', '12분', '59분', '1시간', '5시간', '3일']);
  assert.equal(read(12, { error: null }), '', 'a current one'); assert.equal(read(12, { windows: [] }), '', 'nothing to show'); assert.equal(readingAge(null), ''); assert.equal(read(12, { readAt: now - 7_200_000 }), '2시간');
  assert.deepEqual(currentWindows([{ key: 'session', percent: 90, resetsAt: now - 1 }, { key: 'weekly', percent: 40, resetsAt: now + 1 }, { key: 'x', percent: 5, resetsAt: null }], now),
    [{ key: 'session', percent: 0, resetsAt: null }, { key: 'weekly', percent: 40, resetsAt: now + 1 }, { key: 'x', percent: 5, resetsAt: null }]);
});

test('the card over the composer says what happens next', () => {
  const resetsAt = Date.now() + 3600_000, moving = card({ limit: 'five_hour', resetsAt, on: false, moving: true });
  assert.match(moving, /5시간 한도에 도달했어요/); assert.match(moving, /다른 계정으로 바꿔 이어서/); assert.doesNotMatch(moving, /<input|<button/, 'nothing to choose');
  const all = card({ limit: 'five_hour', resetsAt, on: false, all: true }); assert.match(all, /돌려쓰는 계정이 모두 한도에 도달해/); assert.match(all, /가장 먼저 초기화돼요/); assert.match(all, /<input/);
  assert.match(card({ limit: 'five_hour', resetsAt: Date.now() - 1000, on: false, all: true }), /한도가 초기화된 계정이 있어요/);
  assert.match(card({ limit: 'five_hour', resetsAt, on: false }), /5시간 한도에 도달해 멈췄어요/);
  assert.match(heldSteerLabel('백그라운드 작업'), /백그라운드 작업이 끝나면 다른 계정으로/); assert.match(heldSteerLabel('모든 계정의 한도'), /제한\(모든 계정의 한도\)이 풀리면/);
});
