import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validAccountRotation, validArtifactAccount } from '../apps/local-server/src/account-rotation.js';
import { HELPER_RULE, validAccountRoles } from '../apps/local-server/src/account-roles.js';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
const directory = await mkdtemp(join(tmpdir(), 'ade-rotation-ui-')); after(() => rm(directory, { recursive: true, force: true }));
const outfile = join(directory, 'ui.cjs');
await build({ stdin: { contents: `
  import { renderToStaticMarkup } from 'react-dom/server';
  import { AccountRotationSettings, RotationMenu } from './AccountRotation';
  import { AccountRoles } from './AccountRoles';
  import { AccountUsageChip, AccountUsageList } from './AccountUsage';
  import { ChatStatusLine } from './ChatStatus';
  import { LimitWaitCard } from './ChatLimitWait';
  import { defaultSettings } from './Editor';
  import { emptyState } from './chat-model';
  export { applyRotation, moveRotation, rotationRows, usedAccounts } from './account-rotation';
  export { roleWorkSide } from './chat-model';
  export { parseRoleResult, roleBrief, roleMedia, roleResultPreview } from './role-result';
  export { lastSaid } from './chat-last';
  export const roles = props => renderToStaticMarkup(<AccountRoles save={() => {}} {...props} />);
  export { heldSteerLabel } from './chat-hints';
  export { defaultSettings };
  export const page = (accounts, settings = {}, defaults = { claude: 'a' }) => renderToStaticMarkup(<AccountRotationSettings accounts={accounts} defaults={defaults} settings={{ ...defaultSettings, ...settings }} set={() => {}} />);
  export const menu = (rotation, { settings = {}, set = () => {}, ...props } = {}) => renderToStaticMarkup(<RotationMenu rotation={rotation} current="claude:a" accounts={null} settings={{ ...defaultSettings, ...settings }} set={set ?? undefined} onRotate={async () => {}} {...props} />);
  export const chip = props => renderToStaticMarkup(<AccountUsageChip projectId="p" active refresh={60} colors showSession {...props} />);
  export const usageList = props => renderToStaticMarkup(<AccountUsageList projectId="p" active refresh={60} colors showSession onReview={() => {}} {...props} />);
  export { currentWindows, readingAge } from './usage-account';
  export const card = wait => renderToStaticMarkup(<LimitWaitCard wait={wait} onToggle={async () => {}} onResume={async () => {}} />);
  export const line = (state, props) => renderToStaticMarkup(<ChatStatusLine settings={defaultSettings} context={{ state: { ...emptyState(), agent: 'claude', account: { id: 'a', kind: 'claude-login', label: 'one', hint: '' }, ...state }, share: null }} onAccount={() => {}} {...props} />);
`, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], loader: { '.css': 'empty' }, outfile });
globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document = { addEventListener() {} };
const { applyRotation, moveRotation, rotationRows, usedAccounts, roleWorkSide, parseRoleResult, roleBrief, roleMedia, roleResultPreview, lastSaid, roles, heldSteerLabel, defaultSettings, page, menu, chip, usageList, currentWindows, readingAge, card, line } = require(outfile);
after(() => { delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document; });

const accounts = [{ id: 'k', kind: 'key', label: '회사 키', hint: '' }, { id: 'a', kind: 'claude-login', label: 'one@example.com', hint: '' }, { id: 'b', kind: 'claude-login', label: 'two@example.com', hint: '' }, { id: 't', kind: 'token', label: 'three', hint: '' }, { id: 'e', kind: 'env', label: '환경', hint: '' }].map(account => ({ ...account, agent: 'claude' }));
const codex = [{ id: 'g', kind: 'codex-login', label: 'one@example.com', hint: '', agent: 'codex' }, { id: 'a', kind: 'codex-login', label: 'gpt@example.com', hint: '', agent: 'codex' }, { id: 'ck', kind: 'key', label: 'OpenAI 키', hint: '', agent: 'codex' }], both = [...accounts, ...codex];
const ids = rows => rows.map(row => `${row.account.id}${row.use ? '' : '-'}`).join(' '), named = id => accounts.find(account => account.id === id);

test('all of it is off until the user turns it on, and the server takes the defaults', () => {
  assert.deepEqual([defaultSettings.accountRotation, defaultSettings.artifactAccount, defaultSettings.accountRoles], [{ on: false, accounts: [] }, '', []]);
  assert.ok(validAccountRotation(defaultSettings.accountRotation) && validArtifactAccount(defaultSettings.artifactAccount) && validAccountRoles(defaultSettings.accountRoles));
});

test('the list shows the user\'s order first, then the plan accounts that are not in it, switched off', () => {
  assert.equal(ids(rotationRows({ on: true, accounts: [] }, accounts)), 'a- b- t-');
  assert.equal(ids(rotationRows({ on: true, accounts: [{ id: 't' }, { id: 'gone' }, { id: 'k' }, { id: 'b', off: true }] }, accounts)), 't b- a-', 'a removed account and a key are left out');
});

test('an edit keeps every row\'s place and only sends what the server takes', () => {
  const start = { on: true, accounts: [{ id: 'b', session: 80 }, { id: 'gone' }] };
  const off = applyRotation(start, accounts, named('b'), { off: true });
  assert.deepEqual(off, { on: true, accounts: [{ id: 'b', session: 80, off: true }, { id: 'a', off: true }, { id: 't', off: true }] });
  const on = applyRotation(applyRotation(off, accounts, named('b'), { off: undefined, session: undefined, weekly: 90 }), accounts, named('a'), { off: undefined });
  assert.deepEqual(on.accounts, [{ id: 'b', weekly: 90 }, { id: 'a' }, { id: 't', off: true }]);
  const moved = moveRotation(on, accounts, named('t'), -1); assert.deepEqual(moved.accounts.map(item => item.id), ['b', 't', 'a']);
  assert.equal(moveRotation(moved, accounts, named('b'), -1), moved, 'the first one goes no higher'); assert.equal(moveRotation(moved, accounts, named('a'), 1), moved);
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

test('Claude and Codex accounts stand in one list, whichever tool they belong to', () => {
  const start = { on: true, accounts: [{ id: 'g', agent: 'codex', session: 70 }, { id: 'a' }] }, rows = rotationRows(start, both); assert.deepEqual(rows.map(row => [row.account.agent, row.account.id, row.use]), [['codex', 'g', true], ['claude', 'a', true], ['claude', 'b', false], ['claude', 't', false], ['codex', 'a', false]], 'both tools may have an account of the same id');
  const next = applyRotation(start, both, codex[1], { off: undefined, weekly: 60 }), up = moveRotation(next, both, codex[1], -1); assert.deepEqual(next.accounts.find(item => item.id === 'a' && !item.agent), { id: 'a' }); assert.deepEqual(up.accounts[3], { id: 'a', agent: 'codex', weekly: 60 }); assert.ok(validAccountRotation(up));
  const html = page(both, { accountRotation: start }); assert.equal(html.match(/rotation-item/g).length, 5); assert.match(html, /aria-label="Codex one@example\.com 5시간 한도 %"[^>]*value="70"/); assert.match(html, /aria-label="Claude one@example\.com 5시간 한도 %"/, 'one e-mail with both tools: the controls say which'); assert.doesNotMatch(html, /OpenAI 키/);
  assert.match(page([named('a'), codex[0]]), /aria-label="여러 계정 돌려쓰기"(?![^>]*disabled)/, 'one of each is enough'); assert.doesNotMatch(page(codex), /아티팩트를 모을 계정/, 'Codex has no artifacts');
});

const drawing = { id: 'r', name: '그림', work: '아이콘 만들기', agent: 'codex', account: 'g', model: 'gpt-5.5', effort: 'high' };
test('the roles: who does what, and why nothing goes to one', () => {
  const none = roles({ accounts: both, roles: [] }); assert.match(none, /역할 추가/); assert.doesNotMatch(none, /<ul/); assert.match(roles({ accounts: [named('e')], roles: [] }), /등록된 계정이 없습니다/);
  const html = roles({ accounts: both, roles: [drawing, { ...drawing, id: 'x', name: '글', account: 'gone' }, { ...drawing, id: 'o', name: '쉬는 역할', agent: 'claude', account: 'b', model: undefined, effort: undefined, off: true }] });
  assert.match(html, /<strong>그림<\/strong><small>one@example\.com, [^<]*5\.5[^<]*<\/small>/); assert.match(html, /아이콘 만들기/); assert.match(html, /<small class="warn">계정이 삭제되어 쓰지 않습니다/); assert.match(html, /<strong>쉬는 역할<\/strong><small>two@example\.com, 기본 모델</); assert.match(html, /aria-label="쉬는 역할 역할 사용"(?![^>]*checked)/);
  assert.match(roles({ accounts: both.map(account => account.id === 'g' ? { ...account, signedOut: true } : account), roles: [drawing] }), /로그아웃된 계정이라/); assert.doesNotMatch(roles({ accounts: both, roles: [drawing], compact: true }), /아이콘 만들기/);
  assert.doesNotMatch(roles({ accounts: both, roles: Array.from({ length: 12 }, (_, i) => ({ ...drawing, id: `r${i}` })) }), /역할 추가/); assert.match(page(both, { accountRoles: [drawing] }), /<strong>그림</, 'on the settings page'); assert.match(menu({ chat: null, on: false, accounts: [] }, { accounts: both, settings: { accountRoles: [drawing] } }), /<strong>그림</, 'and in the chat\'s account menu, whether it goes through accounts or not');
});

test('the accounts a chat uses: the ones it goes through and the ones that work for it, each once', () => {
  const account = { id: 'a', kind: 'claude-login', label: 'one', hint: '' }, chat = more => usedAccounts({ agent: 'claude', account, ...more }), keys = list => list?.map(item => `${item.agent ?? 'claude'}:${item.id}${item.roles ? ` ${item.roles.join('+')}` : ''}`), role = (name, id = 'g', more) => ({ id, agent: 'codex', kind: 'codex-login', label: 'gpt', role: name, ...more });
  assert.equal(chat({}), undefined, 'one account: the bar as it always was'); assert.deepEqual(keys(chat({ roleAccounts: [role('그림'), role('글')] })), ['claude:a', 'codex:g 그림+글']);
  const rotation = { chat: null, on: true, accounts: [{ id: 'g', agent: 'codex', kind: 'codex-login', label: 'gpt' }, { ...account, agent: 'claude' }] }; assert.deepEqual(keys(chat({ rotation, roleAccounts: [role('그림')] })), ['codex:g 그림', 'claude:a']); assert.equal(chat({ rotation: { ...rotation, on: false } }), undefined);
  assert.equal(chat({ roleAccounts: [role('그림', 'k', { kind: 'key' })] }), undefined, 'a key has no plan to measure'); assert.equal(usedAccounts({ agent: 'grok', account, rotation }), undefined);
  assert.match(chip({ account: { ...role('그림'), roles: ['그림'] }, accounts: [account], current: 'claude:a' }), /역할: 그림/); assert.match(usageList({ accounts: [account, { ...role('그림'), roles: ['그림'] }], current: 'claude:a' }), /gpt<\/span><small>역할: 그림/);
});

test('the card of handed-over work finds its helper: named, in the answer, or the one that is at it', () => {
  const side = (id, more) => ({ id, title: `일 ${id}`, agent: 'codex', helper: { role: 'r', name: '그림' }, ...more }), sides = [{ id: 's', title: '질문' }, side('h1'), side('h2', { owed: 5 })];
  assert.equal(roleWorkSide({ helper: 'h1' }, undefined, sides).id, 'h1'); assert.equal(roleWorkSide({ role: '그림' }, { content: '끝\n\n[역할: 그림 · 도우미 ID: h1]', isError: false }, sides).id, 'h1'); assert.equal(roleWorkSide({ role: '그림', task: '일 h2' }, undefined, sides)?.id, 'h2'); assert.equal(roleWorkSide({ helper: 's' }, undefined, sides), undefined, 'a side chat is no helper');
});

const pair = [{ id: 'a', kind: 'claude-login', label: 'one', hint: '' }, { id: 'b', kind: 'claude-login', label: 'two', hint: '' }];
test('a chat\'s account menu has its own switch, only where the server offers it', () => {
  assert.match(menu({ chat: null, on: false, accounts: pair }), /이 채팅에서만 켤 수 있습니다/);
  const mine = menu({ chat: true, on: true, accounts: pair }); assert.match(mine, /checked/); assert.match(mine, /이 채팅만 켰습니다/);
  const all = { settings: { accountRotation: { on: true, accounts: [{ id: 'a' }, { id: 'b' }] } } };
  assert.doesNotMatch(menu({ chat: null, on: true, accounts: pair }, all), /이 채팅만/); assert.match(menu({ chat: false, on: false, accounts: pair }, all), /이 채팅만 껐습니다/);
  assert.match(menu({ chat: null, on: false, accounts: pair.slice(0, 1) }), /disabled/); assert.doesNotMatch(menu({ chat: true, on: true, accounts: pair.slice(0, 1) }), /disabled/, 'it can still be switched off');
  assert.match(menu({ chat: true, on: true, accounts: pair }, { current: 'claude:k' }), /지금 계정은 돌려쓸 계정이 아니어서/);
  const rotation = { chat: null, on: false, accounts: pair };
  assert.match(line({ rotation }, { onRotate: async () => {} }), /usage-rotate/); assert.doesNotMatch(line({ rotation }, {}), /usage-rotate/); assert.doesNotMatch(line({}, { onRotate: async () => {} }), /usage-rotate/);
});

test('the same menu manages the order, the limits and the account of the artifacts', () => {
  const settings = { accountRotation: { on: false, accounts: [{ id: 'b', session: 80 }, { id: 'a' }] }, artifactAccount: 'a' }, on = { chat: true, on: true, accounts: [pair[1], pair[0]] };
  const html = menu(on, { accounts, settings }); assert.deepEqual([...html.matchAll(/<strong>([^<]*)/g)].map(found => found[1]), ['two@example.com', 'one@example.com', 'three'], 'in the order they are used');
  assert.match(html, /aria-label="two@example\.com 5시간 한도 %"[^>]*value="80"/); assert.match(html, /aria-label="one@example\.com 우선순위 올리기"/); assert.match(html, /모든 채팅에 적용됩니다/);
  assert.equal(html.match(/aria-selected="true"[^>]*><span class="dd-label">([^<]*)/)?.[1], 'one@example.com');
  const off = menu({ ...on, chat: null, on: false }, { accounts, settings }); assert.doesNotMatch(off, /rotation-item/, 'no list while it is off'); assert.match(off, /아티팩트를 모을 계정/, 'which is a choice of its own'); assert.match(off, /역할 추가/);
  assert.doesNotMatch(menu({ chat: null, on: false, accounts: [] }, { accounts }), /disabled/, 'nothing chosen yet: turning it on starts with every plan account');
  assert.match(menu({ chat: null, on: false, accounts: [] }, { accounts: accounts.slice(0, 2) }), /구독 계정이 2개 이상 있어야 합니다/);
  assert.doesNotMatch(menu(on, { accounts, settings, set: null }), /rotation-item|아티팩트|역할/, 'where the settings cannot be saved only the switch is left');
});

test('the usage of every account: one chip each, the one in use marked', () => {
  const here = chip({ account: pair[0], accounts: pair, current: 'claude:a' }), other = chip({ account: pair[1], accounts: pair, current: 'claude:a' });
  assert.match(here, /data-current/); assert.match(here, /usage-account-name">one</); assert.match(here, /지금 쓰는 계정/); assert.doesNotMatch(other, /data-current|지금 쓰는 계정/); assert.match(other, /usage-account-name">two</);
  const list = usageList({ accounts: pair, current: 'claude:b' }); assert.equal(list.match(/<section/g).length, 2); assert.match(list, /two<\/span><small>지금 쓰는 계정/); assert.doesNotMatch(list, /one<\/span><small>/);
});

test('an old reading says how old it is, and a window that started again since counts from nothing', () => {
  const now = Date.UTC(2026, 11, 28, 12), read = (minutes, more) => readingAge({ windows: [{}], error: '만료', at: now - minutes * 60_000, ...more }, now);
  assert.deepEqual([read(0), read(12), read(59), read(60), read(300), read(3 * 1440)], ['1분', '12분', '59분', '1시간', '5시간', '3일']);
  assert.equal(read(12, { error: null }), '', 'a current one'); assert.equal(read(12, { windows: [] }), '', 'nothing to show'); assert.equal(readingAge(null), ''); assert.equal(read(12, { readAt: now - 7_200_000 }), '2시간');
  assert.deepEqual(currentWindows([{ key: 'session', percent: 90, resetsAt: now - 1 }, { key: 'weekly', percent: 40, resetsAt: now + 1 }, { key: 'x', percent: 5, resetsAt: null }], now),
    [{ key: 'session', percent: 0, resetsAt: null }, { key: 'weekly', percent: 40, resetsAt: now + 1 }, { key: 'x', percent: 5, resetsAt: null }]);
});

test('pictures a role made are shown from its result, and a late result is not something the user said', () => {
  const back = `만들었습니다.\n\n받은 파일:\nC:\\Data\\my chat\\media\\coin.png\n/home/u/Application Support/clip.mp4\n/x/notes.md\n\n바뀐 파일(폴더 기준):\na/b.png\n\n[역할: 이미지·리소스 · 도우미 ID: 12-ab]`;
  assert.deepEqual(roleMedia(back).map(({ type, src }) => [type, src]), [['image', 'C:\\Data\\my chat\\media\\coin.png'], ['video', '/home/u/Application Support/clip.mp4']], 'what it received, not what it changed');
  assert.deepEqual(roleMedia('받은 파일:\n/tmp/made-up.png\n\n설명\n\n받은 파일:\n/x/real.png').map(item => item.src), ['/x/real.png'], "the app's own list is the last one"); assert.deepEqual(roleMedia('그림 /x/a.png'), []); assert.deepEqual(roleMedia(''), []);
  const late = parseRoleResult(`맡긴 일의 결과가 왔습니다.\n\n${back}`); assert.deepEqual([late.role, late.helper, late.media.length], ['이미지·리소스', '12-ab', 2]); assert.match(late.text, /^만들었습니다/); assert.doesNotMatch(late.text, /도우미 ID/); assert.match(roleResultPreview(late), /^이미지·리소스의 결과: 만들었습니다/);
  assert.equal(parseRoleResult('맡긴 일의 결과가 왔습니다. 확인해 줘'), null); assert.equal(parseRoleResult(back), null);
  assert.equal(roleBrief(`${HELPER_RULE('이미지·리소스')}\n\n맡은 일:\n아이콘\n\n맡은 일:\n둘`), '아이콘\n\n맡은 일:\n둘'); assert.equal(roleBrief('맡은 일:\n아이콘'), null);
  const user = (key, text) => ({ kind: 'user', key, text, images: 0 }); assert.equal(lastSaid([user('1', '아이콘 만들어 줘'), user('2', `맡긴 일의 결과가 왔습니다.\n\n${back}`)]).text, '아이콘 만들어 줘');
});

test('the card over the composer says what happens next', () => {
  const resetsAt = Date.now() + 3600_000, moving = card({ limit: 'five_hour', resetsAt, on: false, moving: true });
  assert.match(moving, /5시간 한도에 도달했어요/); assert.match(moving, /다른 계정으로 바꿔 이어서/); assert.doesNotMatch(moving, /<input|<button/, 'nothing to choose');
  const all = card({ limit: 'five_hour', resetsAt, on: false, all: true }); assert.match(all, /돌려쓰는 계정이 모두 한도에 도달해/); assert.match(all, /가장 먼저 초기화돼요/); assert.match(all, /<input/);
  assert.match(card({ limit: 'five_hour', resetsAt: Date.now() - 1000, on: false, all: true }), /한도가 초기화된 계정이 있어요/);
  assert.match(card({ limit: 'five_hour', resetsAt, on: false }), /5시간 한도에 도달해 멈췄어요/);
  assert.match(heldSteerLabel('백그라운드 작업'), /백그라운드 작업이 끝나면 다른 계정으로/); assert.match(heldSteerLabel('모든 계정의 한도'), /제한\(모든 계정의 한도\)이 풀리면/);
});
