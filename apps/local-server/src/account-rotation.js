// "여러 계정 돌려쓰기" (설정 › AI 툴 › 여러 계정, off by default): a chat whose account is used up goes on with the next account of the user's one list, whichever
// tool that account belongs to. Between two Claude accounts only the usage moves: the history, the settings and the memory stay where they are (agent-accounts.js,
// claude-home.js). To an account of the other tool the conversation is carried over (chat-cross.js).
//   settings.accountRotation  { on, accounts: [{ id, agent?, off?, session?, weekly? }] }: the order is the priority; `agent` is left out for Claude; `session` and
//                             `weekly` are the user's own limits (percent of the account's 5-hour and weekly window). `off` keeps a row's place and limits without using it.
//   settings.artifactAccount  the Claude account every artifact is made on (artifact-account.js), or ''.
// A chat can turn it on or off for itself (meta.rotation). Changing the account has the whole conversation read once more by the new account, so a chat
// moves only when its account is used up, and goes back to an account higher in the list only when its cache has run out anyway (chat.js).
// This module holds what is known about the accounts; chat.js does the moving. An account is named by its key: a Claude account by its id, one of another
// tool by `<tool>:<id>` (accountKey).
import { ruleLabel } from './chat-limit.js';

export const ROTATION_AGENTS = ['claude', 'codex'];
export const ROTATE_TEXT = '이 채팅의 계정을 쓸 수 없게 되어 다른 계정으로 바꿨습니다. 끊긴 작업을 이어서 진행하세요.';
// Accounts with a plan of their own. An API key has no plan to use up, and the user's environment is not ADE's to choose.
const PLAN_KINDS = new Set(['claude-login', 'token', 'codex-login']);
const MAX_ACCOUNTS = 32;
// An account a conversation could not be taken to (its CLI did not start) is passed over this long.
const SKIP_MS = 10 * 60_000;
const ID = /^[\w-]{1,64}$/;
export const accountKey = (agent, id) => !agent || agent === 'claude' ? id : `${agent}:${id}`;
export const keyAccount = key => { const at = key.indexOf(':'); return at < 0 ? { agent: 'claude', id: key } : { agent: key.slice(0, at), id: key.slice(at + 1) }; };
const keyOf = item => accountKey(item?.agent, item?.id);
const WINDOW_OF = { five_hour: 'session', seven_day: 'weekly' };
const WINDOW_NAMES = { session: '5시간 한도', weekly: '주간 한도' };
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];
const capital = word => word[0].toUpperCase() + word.slice(1);
const familyOf = text => FAMILIES.find(name => String(text ?? '').toLowerCase().includes(name)) ?? null;

const validPercent = value => value === undefined || (Number.isInteger(value) && value >= 1 && value <= 100);
export function validAccountRotation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.on !== 'boolean' || !Array.isArray(value.accounts) || value.accounts.length > MAX_ACCOUNTS) return false;
  if (Object.keys(value).some(key => !['on', 'accounts'].includes(key))) return false;
  return value.accounts.every((item, at) => item && typeof item === 'object' && !Array.isArray(item) && ID.test(item.id ?? '') && Object.keys(item).every(key => ['id', 'agent', 'off', 'session', 'weekly'].includes(key))
    && (item.agent === undefined || ROTATION_AGENTS.includes(item.agent))
    && (item.off === undefined || typeof item.off === 'boolean') && validPercent(item.session) && validPercent(item.weekly) && value.accounts.findIndex(other => keyOf(other) === keyOf(item)) === at);
}
export const validArtifactAccount = value => value === '' || (typeof value === 'string' && ID.test(value));
export const accountRotation = value => value !== undefined && validAccountRotation(value) ? value : { on: false, accounts: [] };

// What keeps an account from being used now, or null. `reading`: usage.js status (or null when it could not be read: the account then counts as free, and the
// provider's own answer decides). `refusals`: the refusals seen on it. With several reasons the one that lasts longest counts: before it ends nothing is free.
// `ends`: when the account's token does. One that has ended, or that the provider refuses, has no time to wait for.
export function accountBlock({ item, reading, refusals = [], model, now, ends }) {
  if (reading?.denied || ends <= now || refusals.some(refusal => refusal.window === 'token')) return { kind: 'token', label: '토큰 만료', resetsAt: null, rule: true };
  const family = familyOf(model), found = [];
  for (const refusal of refusals) if (refusal.until > now && (!refusal.family || refusal.family === family)) found.push({ kind: 'plan', label: refusal.label, resetsAt: refusal.until });
  for (const window of reading?.windows ?? []) {
    // A window whose reset has passed since it was read starts at zero again.
    if (window.resetsAt && window.resetsAt <= now) continue;
    const rule = item[window.key], named = Object.hasOwn(WINDOW_NAMES, window.key);
    if (named && rule !== undefined && window.percent >= rule) found.push({ kind: 'rule', label: ruleLabel('usage', { window: window.key, percent: rule }), resetsAt: window.resetsAt ?? null });
    else if (window.percent >= 100 && (named || (family && familyOf(window.key) === family))) found.push({ kind: 'plan', label: WINDOW_NAMES[window.key] ?? `${capital(family)} 한도`, resetsAt: window.resetsAt ?? null });
  }
  if (!found.length) return null;
  const last = found.reduce((a, b) => (b.resetsAt ?? 0) > (a.resetsAt ?? 0) ? b : a);
  // `rule`: the user's own limit is reached, so nothing more may be sent on this account; without it only the provider's limit stands (extra usage may carry on over that).
  return { ...last, rule: found.some(block => block.kind === 'rule') };
}

// `account(id, agent)` and `readUsage(id, agent)`: what is known about an account and its plan windows. `model` below is the chat's model, or a function that names
// the one it would use with an agent.
export function createAccountRotation({ settings, account, readUsage, waitMs = 4000, now = Date.now }) {
  const refused = new Map(); // account key -> [{ label, window, family, until, at }]
  const usable = item => { const found = account(item.id, item.agent ?? 'claude'); return Boolean(found && PLAN_KINDS.has(found.kind) && !found.signedOut); };
  const list = () => settings().accounts.filter(item => !item.off && usable(item));
  const modelOf = (model, item) => typeof model === 'function' ? model(item.agent ?? 'claude', item.id) : model;
  // A slow answer must not hold a message back: the account then counts as free.
  const reading = async item => {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs, null); timer.unref?.(); });
    try { return await Promise.race([readUsage(item.id, item.agent ?? 'claude').catch(() => null), late]); } finally { clearTimeout(timer); }
  };
  // A sign-in and a token of one subscription are two accounts with one plan: a limit met on one stands for the other. (`shared`: a token that may be anybody's in its organization.)
  const planOf = (agent, id) => { const identity = account(id, agent)?.identity; return identity?.accountKey && !identity.shared ? identity.accountKey : null; };
  const metElsewhere = (key, item) => {
    const plan = planOf(item.agent ?? 'claude', item.id);
    return !plan ? [] : [...refused].flatMap(([other, refusals]) => { const { agent, id } = keyAccount(other); return other === key || planOf(agent, id) !== plan ? [] : refusals.filter(refusal => refusal.window !== 'token' && refusal.window !== 'start'); });
  };
  async function block(item, model) {
    const key = keyOf(item), read = await reading(item), stands = refusal => (refusal.until > now()
      // The provider can give a window back early: a reading taken after the refusal that shows room again ends it.
      && !(refusal.window === 'token' && read?.readAt > refusal.at && !read.denied && read.windows?.length)
      && !(refusal.window && read?.readAt > refusal.at + 60_000 && read.windows?.some(window => window.key === refusal.window && window.percent < 95)));
    const kept = (refused.get(key) ?? []).filter(stands);
    if (kept.length) refused.set(key, kept); else refused.delete(key);
    return accountBlock({ item, reading: read, refusals: [...kept, ...metElsewhere(key, item).filter(stands)], model: modelOf(model, item), now: now(), ends: account(item.id, item.agent ?? 'claude')?.expiresAt });
  }
  const note = (key, refusal) => refused.set(key, [...(refused.get(key) ?? []).filter(item => item.until > now() && (item.window !== refusal.window || item.family !== refusal.family)), { ...refusal, at: now() }]);
  return {
    // Whether chats that made no choice of their own use it, and the accounts there are to use, first one first.
    on: () => settings().on === true,
    accounts: () => list().map(item => ({ agent: item.agent ?? 'claude', id: item.id })),
    size: () => list().length,
    find: account,
    // The provider refused a turn on this account until `resetsAt` (chat-resume.js limitRefusal). A limit named after a model is only that model's.
    refuse(key, { limit, resetsAt }, model) {
      const window = WINDOW_OF[limit] ?? null, family = window ? null : familyOf(limit) ?? (limit ? familyOf(model) : null);
      note(key, { window, family, label: WINDOW_NAMES[window] ?? (family ? `${capital(family)} 한도` : '사용 한도'), until: resetsAt });
    },
    // A turn was refused because the account's token has ended or was taken back. Looked at again after a while: the reading then says the same, or that it works.
    refuseToken(key) { note(key, { window: 'token', family: null, label: '토큰 만료', until: now() + SKIP_MS }); },
    // It has a new one.
    forget(agent, id) { refused.delete(accountKey(agent, id)); },
    // The conversation could not be taken to this account.
    skip(key) { note(key, { window: 'start', family: null, label: '시작 실패', until: now() + SKIP_MS }); },
    // Where a chat on `current` should go on: null = stay (it has room, or the user chose an account outside the list), `{ to, block }` = the first account with room,
    // `{ to: null, block, resetsAt }` = none has any; `resetsAt` is when the first of them has again (null: not known). `among(agent, id)`: only these.
    async next(current, model, among = () => true) {
      const items = list().filter(item => keyOf(item) === current || among(item.agent ?? 'claude', item.id)), here = items.find(item => keyOf(item) === current), own = here && await block(here, model);
      if (!own) return null;
      const others = items.filter(item => item !== here), blocks = await Promise.all(others.map(item => block(item, model))), free = blocks.indexOf(null);
      if (free >= 0) return { to: keyOf(others[free]), block: own };
      const resets = [own, ...blocks].map(item => item.resetsAt).filter(Boolean);
      return { to: null, block: own, resetsAt: resets.length ? Math.min(...resets) : null };
    },
    // The first account above `current` in the list that has room, or null. `among`: only these (the others would cost more than going back is worth).
    async above(current, model, among = () => true) {
      const items = list(), higher = items.slice(0, Math.max(0, items.findIndex(item => keyOf(item) === current))).filter(item => among(item.agent ?? 'claude', item.id));
      const blocks = await Promise.all(higher.map(item => block(item, model)));
      const free = blocks.indexOf(null);
      return free < 0 ? null : keyOf(higher[free]);
    },
    // Whether this one account has room now: null, or what keeps it from being used (account-roles.js; it need not be in the list).
    room: (agent, id, model) => block(settings().accounts.find(item => keyOf(item) === accountKey(agent, id)) ?? { id, ...(agent !== 'claude' && { agent }) }, model)
  };
}
