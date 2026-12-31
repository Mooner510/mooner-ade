import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountDetail, accountNameParts, accountGroups, accountIcon, accountKindWord, tokenEnd, tokenEndFrom, usageAccountView } from '../apps/web/src/usage-account.ts';
import { shortAccountName } from '../apps/web/src/account-name.ts';
import { CLAUDE_TOKEN_MS, tokenEnd as serverTokenEnd } from '../apps/local-server/src/account-token.js';

// Long-lived tokens as accounts on the page: told apart from the sign-ins everywhere an account is named, and the form that adds one (AccountToken.tsx).
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
const directory = await mkdtemp(join(tmpdir(), 'ade-token-ui-')); after(() => rm(directory, { recursive: true, force: true }));
const outfile = join(directory, 'ui.cjs');
await build({ stdin: { contents: `
  import { renderToStaticMarkup } from 'react-dom/server';
  import { TokenPanel } from './AccountToken';
  import { LimitWaitCard } from './ChatLimitWait';
  export { tokenDone } from './AccountToken';
  export const panel = props => renderToStaticMarkup(<TokenPanel busy={false} onMake={() => {}} onAdded={() => {}} onClose={() => {}} {...props} />);
  export const card = wait => renderToStaticMarkup(<LimitWaitCard wait={wait} onToggle={async () => {}} onResume={async () => {}} />);
`, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], loader: { '.css': 'empty' }, outfile });
const { panel, card, tokenDone } = require(outfile);

const DAY = 86_400_000, NOW = new Date(2026, 11, 31, 12).getTime();
const login = { id: 'a', kind: 'claude-login', label: 'me@corp.com', hint: 'me@corp.com', identity: { email: 'me@corp.com', plan: 'Max' } };
const token = { id: 't', kind: 'token', label: 'me@corp.com (토큰)', hint: 'me@corp.com', identity: { email: 'me@corp.com', plan: 'Max' }, expiresAt: NOW + 365 * DAY };

test('a token is no sign-in: its own word, icon and heading', () => {
  assert.equal(accountKindWord.token, '토큰'); assert.notEqual(accountKindWord.token, accountKindWord['claude-login']);
  assert.ok(!['key', 'claude-login', 'codex-login'].some(kind => accountIcon[kind] === accountIcon.token));
  assert.equal(usageAccountView(token).kind, '토큰');
  const groups = accountGroups([{ kind: 'key', id: 'k' }, token, { kind: 'env', id: 'e' }, login, { kind: 'codex-login', id: 'c' }]);
  assert.deepEqual(groups.map(group => [group.name, group.accounts.map(account => account.id)]), [['로그인', ['a', 'c']], ['토큰', ['t']], ['API 키', ['k']], ['환경 설정', ['e']]]);
  assert.deepEqual(accountGroups([login]).map(group => group.id), ['login'], 'a heading without accounts is left out');
});

test('a narrow chip shortens the name, not the word that tells a token from the sign-in of the same e-mail', () => {
  const parts = label => Object.values(accountNameParts({ label, kind: 'token' }));
  assert.deepEqual(parts('me@corp.com (토큰)'), ['me@corp.com', '토큰']); assert.deepEqual(parts('me@corp.com (Corp, 토큰)'), ['me@corp.com (Corp)', '토큰']);
  assert.deepEqual(parts('회사 팀'), ['회사 팀', '토큰'], 'a name of the user\'s own');
  assert.deepEqual(accountNameParts(login), { name: login.label, mark: '' });
});

test('a token says when it ends, and that it is time for the next one', () => {
  assert.deepEqual(tokenEnd(NOW + 365 * DAY, NOW), { text: '2027-12-31 만료', state: 'ok' });
  assert.deepEqual(tokenEnd(NOW + 30 * DAY, NOW), { text: '30일 뒤 만료', state: 'soon' });
  assert.deepEqual(tokenEnd(NOW + DAY / 2, NOW), { text: '오늘 안에 만료', state: 'soon' });
  assert.deepEqual(tokenEnd(NOW, NOW), { text: '만료됨', state: 'over' });
  assert.equal(tokenEnd(undefined, NOW), null, 'an unknown end is not made up');
  const soon = { ...token, expiresAt: Date.now() + 3.5 * DAY };
  assert.equal(accountDetail(soon), 'Max, 토큰, 3일 뒤 만료', 'the e-mail its name begins with is not said twice');
  assert.equal(accountDetail({ ...soon, expiresAt: undefined }), 'Max, 토큰');
  assert.equal(accountDetail({ ...login, expiresAt: soon.expiresAt }), 'Max, 구독', 'only a token has an end');
});

test('the date box: a Claude token works for a year from its day, a Codex one through the day it ends', () => {
  assert.equal(tokenEndFrom('claude', '2026-12-31'), new Date(2026, 11, 31).getTime() + CLAUDE_TOKEN_MS);
  assert.equal(tokenEndFrom('codex', '2027-03-31'), new Date(2027, 2, 31, 23, 59, 59).getTime());
  assert.equal(tokenEndFrom('codex', ''), undefined); assert.equal(tokenEndFrom('claude', ''), undefined);
  assert.equal(serverTokenEnd(tokenEndFrom('claude', '2026-12-31'), NOW), tokenEndFrom('claude', '2026-12-31'), 'the server takes it');
  assert.throws(() => serverTokenEnd(tokenEndFrom('claude', '2025-12-01'), NOW), /이미 만료된/);
});

test('the short name on a phone keeps the word that tells a token from the sign-in', () => {
  assert.equal(shortAccountName(token, [login, token]), 'me (토큰)');
  assert.equal(shortAccountName(login, [login, token]), 'me', 'the token of the same e-mail does not take its short name');
  const other = { id: 'o', kind: 'token', label: 'me@home.com (토큰)', hint: '' };
  assert.equal(shortAccountName(token, [token, other]), token.label, 'two tokens that would read the same keep their e-mails');
});

test('the form: how each tool\'s token is made, what it cannot do, and a password box for a pasted one', () => {
  const claude = panel({ agent: 'claude' });
  assert.match(claude, /1년 토큰 추가/); assert.match(claude, /브라우저에서 발급/); assert.match(claude, /claude\.ai 커넥터, Remote Control에는 쓸 수 없어/);
  assert.match(claude, /<input type="password"[^>]*placeholder="sk-ant-oat01-…"/); assert.match(claude, /발급한 날/); assert.match(claude, /<input type="date" max="\d{4}-\d\d-\d\d" value="\d{4}-\d\d-\d\d"/);
  const codex = panel({ agent: 'codex' });
  assert.match(codex, /액세스 토큰 추가/); assert.match(codex, /Business·Enterprise/); assert.match(codex, /발급 화면 열기/); assert.match(codex, /만료일 \(선택\)/); assert.match(codex, /<input type="date" min="[^"]+" value=""/);
  const next = panel({ agent: 'claude', replace: token });
  assert.match(next, /me@corp\.com \(토큰\)의 토큰 바꾸기/); assert.doesNotMatch(next, /이름 \(선택\)/, 'the row keeps its name');
  assert.match(panel({ agent: 'claude', busy: true }), /class="set-btn primary" disabled=""[^>]*><span[^>]*>open_in_new/, 'one approval at a time');
});

test('what is said once it is in', () => {
  assert.equal(tokenDone(token), 'me@corp.com (토큰) 계정을 추가했습니다. 2027-12-31에 만료됩니다.');
  assert.match(tokenDone({ ...token, renewed: true }), /새 토큰으로 바꿨습니다/);
  assert.match(tokenDone({ ...token, expiresAt: undefined, unchecked: true }), /추가했습니다\. 지금은 토큰이 유효한지 확인하지 못했습니다/);
});

test('a chat whose token ended goes on with another account, and no limit is blamed', () => {
  const html = card({ limit: 'token', resetsAt: Date.now(), on: false, moving: true });
  assert.match(html, /토큰이 만료되었거나 취소됐어요/); assert.doesNotMatch(html, /한도/);
  assert.match(card({ limit: 'five_hour', resetsAt: Date.now(), on: false, moving: true }), /5시간 한도에 도달했어요/);
});
