// "여러 계정 돌려쓰기" (설정 › AI 툴 › Claude Code, off by default): a Claude chat whose account is used up goes on with the next account of the user's list,
// in the same conversation. Only the usage moves: the history, the settings and the memory stay where they are (agent-accounts.js, claude-home.js).
//   settings.accountRotation  { on, accounts: [{ id, off?, session?, weekly? }] }: the order is the priority; `session` and `weekly` are the user's own
//                             limits (percent of the account's 5-hour and weekly window). `off` keeps a row's place and limits without using the account.
//   settings.artifactAccount  the account every artifact is made on (artifact-account.js), or ''.
// A chat can turn it on or off for itself (meta.rotation). Changing the account writes the whole conversation to the new account's prompt cache once, so a chat
// moves only when its account is used up, and goes back to an account higher in the list only when its cache has run out anyway (chat.js).
// This module holds what is known about the accounts; chat.js does the moving.
import { ruleLabel } from './chat-limit.js';

export const ROTATION_AGENT = 'claude';
export const ROTATE_TEXT = '사용 한도에 닿아 다른 계정으로 바꿨습니다. 한도 때문에 끊긴 작업을 이어서 진행하세요.';
// Accounts with a plan of their own. An API key has no plan to use up, and the user's environment is not ADE's to choose.
const PLAN_KINDS = new Set(['claude-login', 'token']);
const MAX_ACCOUNTS = 32;
const ID = /^[\w-]{1,64}$/;
const WINDOW_OF = { five_hour: 'session', seven_day: 'weekly' };
const WINDOW_NAMES = { session: '5시간 한도', weekly: '주간 한도' };
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];
const capital = word => word[0].toUpperCase() + word.slice(1);
const familyOf = text => FAMILIES.find(name => String(text ?? '').toLowerCase().includes(name)) ?? null;

const validPercent = value => value === undefined || (Number.isInteger(value) && value >= 1 && value <= 100);
export function validAccountRotation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.on !== 'boolean' || !Array.isArray(value.accounts) || value.accounts.length > MAX_ACCOUNTS) return false;
  if (Object.keys(value).some(key => !['on', 'accounts'].includes(key))) return false;
  return value.accounts.every((item, at) => item && typeof item === 'object' && !Array.isArray(item) && ID.test(item.id ?? '') && Object.keys(item).every(key => ['id', 'off', 'session', 'weekly'].includes(key))
    && (item.off === undefined || typeof item.off === 'boolean') && validPercent(item.session) && validPercent(item.weekly) && value.accounts.findIndex(other => other?.id === item.id) === at);
}
export const validArtifactAccount = value => value === '' || (typeof value === 'string' && ID.test(value));
export const accountRotation = value => value !== undefined && validAccountRotation(value) ? value : { on: false, accounts: [] };

// What keeps an account from being used now, or null. `reading`: usage.js status (or null when it could not be read: the account then counts as free, and the
// provider's own answer decides). `refusals`: the refusals seen on it. With several reasons the one that lasts longest counts: before it ends nothing is free.
export function accountBlock({ item, reading, refusals = [], model, now }) {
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

export function createAccountRotation({ settings, account, readUsage, waitMs = 4000, now = Date.now }) {
  const refused = new Map(); // account id -> [{ label, window, family, until, at }]
  const usable = id => { const found = account(id); return Boolean(found && PLAN_KINDS.has(found.kind) && !found.signedOut); };
  const list = () => settings().accounts.filter(item => !item.off && usable(item.id));
  // A slow answer must not hold a message back: the account then counts as free.
  const reading = async id => {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs, null); timer.unref?.(); });
    try { return await Promise.race([readUsage(id).catch(() => null), late]); } finally { clearTimeout(timer); }
  };
  async function block(item, model) {
    const read = await reading(item.id), kept = (refused.get(item.id) ?? []).filter(refusal => refusal.until > now()
      // The provider can give a window back early: a reading taken after the refusal that shows room again ends it.
      && !(refusal.window && read?.readAt > refusal.at + 60_000 && read.windows?.some(window => window.key === refusal.window && window.percent < 95)));
    if (kept.length) refused.set(item.id, kept); else refused.delete(item.id);
    return accountBlock({ item, reading: read, refusals: kept, model, now: now() });
  }
  return {
    // Whether chats that made no choice of their own use it, and the accounts there are to use, first one first.
    on: () => settings().on === true,
    ids: () => list().map(item => item.id),
    size: () => list().length,
    // The provider refused a turn on this account until `resetsAt` (chat-resume.js limitRefusal). A limit named after a model is only that model's.
    refuse(id, { limit, resetsAt }, model) {
      const window = WINDOW_OF[limit] ?? null, family = window ? null : familyOf(limit) ?? (limit ? familyOf(model) : null);
      refused.set(id, [...(refused.get(id) ?? []).filter(item => item.until > now() && (item.window !== window || item.family !== family)),
        { window, family, label: WINDOW_NAMES[window] ?? (family ? `${capital(family)} 한도` : '사용 한도'), until: resetsAt, at: now() }]);
    },
    // Where a chat on `current` should go on: null = stay (it has room, or the user chose an account outside the list), `{ to, block }` = the first account with room,
    // `{ to: null, block, resetsAt }` = none has any; `resetsAt` is when the first of them has again (null: not known).
    async next(current, model) {
      const items = list(), here = items.find(item => item.id === current), own = here && await block(here, model);
      if (!own) return null;
      const others = items.filter(item => item !== here), blocks = await Promise.all(others.map(item => block(item, model))), free = blocks.indexOf(null);
      if (free >= 0) return { to: others[free].id, block: own };
      const resets = [own, ...blocks].map(item => item.resetsAt).filter(Boolean);
      return { to: null, block: own, resetsAt: resets.length ? Math.min(...resets) : null };
    },
    // The first account above `current` in the list that has room, or null.
    async above(current, model) {
      const items = list(), higher = items.slice(0, Math.max(0, items.findIndex(item => item.id === current)));
      const blocks = await Promise.all(higher.map(item => block(item, model)));
      return higher[blocks.indexOf(null)]?.id ?? null;
    }
  };
}
