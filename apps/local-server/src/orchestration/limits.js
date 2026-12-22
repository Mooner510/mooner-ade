// What an orchestrator and its runners may spend (docs/ORCHESTRATOR.md, "사용량과 크레딧"). Three things are watched:
//   credit    Extra usage beyond a plan, and an API key (which is nothing but credit), per account: `settings.orchestration.credit[agent][account]`
//             = { allow, capUsd }. Nothing listed means not allowed. A runner is never started on an API key account that is not allowed. A
//             subscription account that is not allowed stops its runners when a plan window (5-hour or weekly) is used up, or when extra
//             usage starts to grow while a window is about to be (99% or more). A past extra-usage balance, or one that grows while every
//             such window still has room, does not stop it, and a hold from that balance ends on the next look. An allowed one stops at
//             `capUsd` (0: no cap).
//   group     The orchestrator's own rules (`config.limit`, the same kinds a single chat has, chat-limit.js): `cost` over everything it and its
//             runners spent; `share` and `usage` of a plan window, applied to every account its runners use; and the same three for one
//             account (`accounts['<agent>:<account>']`).
//   the read  `usage`, the tool: every account with what is left of its windows, when they reset, and whether credit may be spent.
// A rule that is reached becomes a stop in the ledger (`limit.stops`): the runners it covers are interrupted, a new start or message to them is
// refused (the tool says why; the chat itself refuses through its `guard`, chat.js), the orchestrator and the user are told. The orchestrator's
// own chat goes on: it has to tell the user and decide what to do. A stop ends when its rule no longer holds (the window reset, the user raised
// the limit). Plan numbers are an estimate read from the provider every 30 seconds to 3 minutes, so a stop comes that much late.
//   host: what the local server lends this module
//     settings()                       the app-wide orchestration settings
//     accounts()                       -> { [agent]: { defaultId, accounts: [{ id, kind: 'cli' | 'key' | 'token' | 'claude-login' | 'codex-login', label }] } }
//     usage(agent, account, { force }) -> the provider's reading for an account (usage.js status)
//     chat(projectId, chatId)          -> an open chat session or undefined
//     orchestratorCost(orchId)         -> what the orchestrator's own chat has cost so far
//     note(orchId, key, line)          a line for the orchestrator's next notice (wake.js)
//     changed(events?)                 tells the windows
import { fault } from '../files.js';
import { evaluateLimit, normalizeLimit, ruleLabel, WINDOWS } from '../chat-limit.js';
import { defineTool } from './tools.js';
import { spentBy } from './runners.js';

const AGENTS = ['claude', 'codex', 'grok'], OPTIONS = { cost: true, windows: Object.keys(WINDOWS) }, BUSY = ['working', 'attention'];
const HOLD_MS = 3_600_000, KEEP_MS = 6 * 3_600_000, READ_MS = 5000;
// A plan window this full is told to the orchestrator once per level and period (a notice, never a stop: only the user's own rules stop work).
// Measured: a weekly window went from 7% to 85% and a Fable one from 2% to 93% in about six hours, and nothing told the orchestrator on the way.
const WARN_AT = [70, 90];
// A rule in the words an agent reads (`rule`) and in the user's (`label`, chat-limit.js ruleLabel).
const said = (kind, rule) => ({ rule: kind === 'cost' ? `cost limit $${rule.toFixed(2)}` : `${rule.window} window ${kind === 'usage' ? 'usage' : 'share'} ${rule.percent}%`, label: ruleLabel(kind, rule) });
const money = value => `$${value.toFixed(2)}`;
const ACCOUNT_KEY = /^(claude|codex|grok):[\w.:@-]{1,128}$/;
const clip = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const iso = at => at ? new Date(at).toISOString() : null;
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
const rules = value => { try { const limit = normalizeLimit(value, OPTIONS); if (!limit) return null; const { compact, ...kept } = limit; return kept; } catch { return undefined; } };

// An orchestrator's rules as they are saved (settings.js orchConfig): { cost?, share?, usage?, accounts?: { '<agent>:<account>': { cost?, share?, usage? } } }.
// undefined: the value is not a valid set of rules. null: no rule at all.
export function groupLimit(value) {
  if (value == null) return null;
  const input = object(value);
  if (!input || Object.keys(input).some(key => !['cost', 'share', 'usage', 'accounts'].includes(key))) return undefined;
  const { accounts, ...own } = input, top = rules(own);
  if (top === undefined) return undefined;
  const per = {};
  for (const [key, rule] of Object.entries(object(accounts) ?? {})) {
    if (!ACCOUNT_KEY.test(key)) return undefined;
    const clean = rules(rule);
    if (clean === undefined) return undefined;
    if (clean) per[key] = clean;
  }
  if (accounts !== undefined && !object(accounts)) return undefined;
  const limit = { ...top, ...(Object.keys(per).length && { accounts: per }) };
  return Object.keys(limit).length ? limit : null;
}
// The subscription windows a credit-off account may spend. Extra usage is the bill past one of these, not a balance of its own.
const PLAN_WINDOWS = ['session', 'weekly'];
// A poll is 30 seconds to 3 minutes behind the bill, so growth this close to full is the moment extra usage starts. Under it, the plan still
// covers the account: the monthly extra-usage total can stay high, and even tick, after an earlier window already reset.
const EXTRA_NEAR = 99;
const planWindows = windows => (windows ?? []).filter(item => PLAN_WINDOWS.includes(item.key) && Number.isFinite(item.percent));
// A full window whose reset time is behind us is a reading from before the reset (a 429 serves the last good one, usage.js), not one used up again.
const usedUp = (windows, at) => planWindows(windows).filter(item => item.percent >= 100 && !(item.resetsAt > 0 && item.resetsAt <= at));
const approaching = windows => planWindows(windows).filter(item => item.percent >= EXTRA_NEAR && item.percent < 100);
const soonest = (items, at) => {
  if (!items.length) return null;
  const future = items.filter(item => item.resetsAt > at);
  return [...(future.length ? future : items)].sort((a, b) => (a.resetsAt || Infinity) - (b.resetsAt || Infinity))[0];
};
const percentText = value => { const rounded = Math.round(value * 10) / 10; return Number.isInteger(rounded) ? String(rounded) : String(rounded); };
// What the user reads names the window and its percent, the same numbers as the meter, so a stop never says extra usage while the plan still has room.
const extraStop = (scopeName, window, resetsAt) => window
  ? { id: `credit:${scopeName}`, scope: scopeName, rule: `${window.key} window ${percentText(window.percent)}% (extra usage starting, credit not allowed)`, label: `${WINDOWS[window.key]} ${percentText(window.percent)}%, 추가 사용 시작, 크레딧 허용 안 함`, resetsAt }
  : { id: `credit:${scopeName}`, scope: scopeName, rule: 'extra usage is being spent (credit not allowed)', label: '추가 사용량 발생, 크레딧 허용 안 함', resetsAt };
// What an account has spent beyond its plan this period, as its provider reports it (dollars), or null when it reports nothing.
const creditUsed = reading => typeof reading?.credit?.used === 'number' ? reading.credit.used : typeof reading?.codexCredits?.limit?.used === 'number' ? reading.codexCredits.limit.used : null;

export function createLimits({ store, host, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const kindOf = (agent, id) => host.accounts()?.[agent]?.accounts.find(item => item.id === id)?.kind ?? null;
  const permission = (agent, id) => { const rule = host.settings().credit?.[agent]?.[id]; return { allow: rule?.allow === true, capUsd: rule?.allow === true ? rule.capUsd ?? 0 : 0 }; };
  // A reading that takes long is not waited for (a runner's start should not hang on a provider): the next look finds it finished.
  const read = (agent, id, force = false) => {
    let timer;
    const late = new Promise(resolve => { timer = setTimer(() => resolve({ windows: [], error: 'the provider did not answer in time' }), READ_MS); timer?.unref?.(); });
    return Promise.race([Promise.resolve().then(() => host.usage(agent, id, { force })).catch(error => ({ windows: [], error: error.message })), late]).finally(() => clearTimer(timer));
  };
  const key = (agent, id) => `${agent}:${id}`;
  // What a runner has cost (runners.js spentBy): the turns that ended and an estimate of the one in flight, subagents included. A long turn of a
  // runner that fans out is where the money goes, so a rule must not wait for it to end.
  const costOf = runner => spentBy(runner, host.chat(runner.projectId, runner.chatId)?.state());
  const month = at => { const date = new Date(at); return date.getFullYear() * 12 + date.getMonth(); };
  // What every orchestrator's runners spent on an API key account this month: the cap on such an account is ADE's own count.
  async function keySpend(agent, id) {
    let sum = 0;
    for (const entry of await store.list()) for (const runner of (await store.ledger(entry.id)).runners) if (runner.agent === agent && runner.account === id && month(runner.startedAt ?? 0) === month(now())) sum += costOf(runner);
    return sum;
  }
  const stopsOf = ledger => ledger.limit?.stops ?? [];
  const covers = (stop, runner) => stop.scope === 'all' || stop.scope === key(runner.agent, runner.account);

  // One look at an orchestrator: which rules are reached now. -> { hits: [{ id, scope, rule, resetsAt? }], base }
  // `also`: an account a runner is about to be started on, looked at like one in use.
  async function evaluate(orchId, { force = false, also = null } = {}) {
    const entry = await store.get(orchId), ledger = await store.ledger(orchId), limit = (await store.config(orchId)).limit ?? null;
    const members = ledger.runners.filter(item => item.state !== 'archived'), inUse = new Map();
    for (const runner of members) if (runner.state === 'live') inUse.set(key(runner.agent, runner.account), { agent: runner.agent, id: runner.account });
    // An account that is stopped stays looked at until its rule no longer holds, with or without a runner on it.
    for (const stop of stopsOf(ledger)) if (stop.scope !== 'all') inUse.set(stop.scope, { agent: stop.scope.slice(0, stop.scope.indexOf(':')), id: stop.scope.slice(stop.scope.indexOf(':') + 1) });
    if (also) inUse.set(key(also.agent, also.id), also);
    const hits = [], warnings = [], base = { ...ledger.limit?.base };
    const total = members.reduce((sum, runner) => sum + costOf(runner), 0) + (Number(await host.orchestratorCost?.(orchId)) || 0);
    if (limit?.cost && total >= limit.cost) hits.push({ id: 'cost', scope: 'all', ...said('cost', limit.cost) });
    for (const [name, account] of inUse) {
      const kind = kindOf(account.agent, account.id), allowed = permission(account.agent, account.id), own = limit?.accounts?.[name];
      const spent = members.filter(runner => key(runner.agent, runner.account) === name).reduce((sum, runner) => sum + costOf(runner), 0);
      if (kind === 'key') {
        if (!allowed.allow) hits.push({ id: `credit:${name}`, scope: name, rule: 'credit not allowed (API key)', label: 'API 키 크레딧 허용 안 함' });
        else if (allowed.capUsd > 0 && await keySpend(account.agent, account.id) >= allowed.capUsd) hits.push({ id: `credit:${name}`, scope: name, rule: `credit cap ${money(allowed.capUsd)}`, label: `크레딧 상한 ${money(allowed.capUsd)}` });
        if (own?.cost && spent >= own.cost) hits.push({ id: `own:${name}`, scope: name, ...said('cost', own.cost) });
        continue;
      }
      const reading = await read(account.agent, account.id, force), windows = reading.windows?.length ? reading.windows : null, extra = creditUsed(reading);
      // Nothing could be read this time: what held on this account still holds, until its window was due to reset (a few hours when that is
      // not known). A stop does not end, and come back a minute later, because one reading failed.
      if (!windows && extra === null) for (const stop of stopsOf(ledger)) if (stop.scope === name && now() < (stop.resetsAt ?? stop.at + KEEP_MS)) hits.push(stop);
      // Credit on a subscription: not allowed, the plan windows are all there is; allowed, up to the cap.
      // `credit.used` is the provider's monthly extra-usage total (Claude `extra_usage.used_credits`, Codex spend used). It stays after a window
      // resets, so it is not "extra usage is being spent now". The provider's per-turn `isUsingOverage` is not in this reading.
      if (!allowed.allow) {
        const full = usedUp(windows, now())[0], seen = base[`credit:${name}`], hold = base[`hold:${name}`], near = soonest(approaching(windows), now());
        const room = planWindows(windows).length > 0 && planWindows(windows).every(item => item.percent < EXTRA_NEAR);
        if (extra !== null && (seen === undefined || extra < seen)) base[`credit:${name}`] = extra; // the first reading, or a new period
        if (full) hits.push({ id: `credit:${name}`, scope: name, rule: `${full.key} plan window used up (credit not allowed)`, label: `${WINDOWS[full.key]} 한도 소진, 크레딧 허용 안 함`, resetsAt: full.resetsAt });
        // Both windows still have room: a balance, a balance that ticks, and a hold pinned to a later reset do not stop the account.
        else if (room) { if (hold) delete base[`hold:${name}`]; if (extra !== null) base[`credit:${name}`] = extra; }
        // Just before a window is used up, growth means the bill has already crossed. Rest until that window resets (an hour when it has no time),
        // not until a fuller weekly window does, and not after the percent has fallen back.
        else if (hold && now() < hold) hits.push(extraStop(name, near, hold));
        else if (hold) { delete base[`hold:${name}`]; if (extra !== null) base[`credit:${name}`] = extra; }
        else if (near && extra !== null && seen !== undefined && extra > seen + 0.005) {
          base[`hold:${name}`] = near.resetsAt > now() ? near.resetsAt : now() + HOLD_MS;
          hits.push(extraStop(name, near, base[`hold:${name}`]));
        }
      } else if (allowed.capUsd > 0 && extra !== null && extra >= allowed.capUsd) hits.push({ id: `credit:${name}`, scope: name, rule: `credit cap ${money(allowed.capUsd)}`, label: `크레딧 상한 ${money(allowed.capUsd)}` });
      // A window that crossed a level since the last look (and every first look at one already over it) is told once; a new period starts it again.
      for (const item of windows ?? []) {
        if (!Number.isFinite(item.percent)) continue;
        const id = `warn:${name}:${item.key}`, level = WARN_AT.filter(at => item.percent >= at).at(-1) ?? 0, seen = base[id] ?? 0;
        if (level > seen) warnings.push({ name, item, level });
        if (level) base[id] = Math.max(level, seen); else delete base[id];
      }
      // The orchestrator's window rules apply to every account it uses; an account's own rules come on top.
      for (const [id, rule, cost] of [[`group:${name}`, limit && { share: limit.share, usage: limit.usage }, undefined], [`own:${name}`, own, spent]]) {
        if (!rule || (!rule.share && !rule.usage && !rule.cost)) continue;
        const result = evaluateLimit({ ...rule, base: base[id] }, { cost, windows });
        if (result.base) base[id] = result.base;
        if (result.hit) hits.push({ id, scope: name, ...said(result.hit.kind, rule[result.hit.kind]), ...(result.hit.resetsAt && { resetsAt: result.hit.resetsAt }) });
      }
    }
    return { entry, ledger, hits: hits.filter((hit, index) => hits.findIndex(other => other.id === hit.id) === index), base, warnings };
  }
  // The ledger follows what `evaluate` found: new stops interrupt and are told, ended ones are told too.
  async function settle(orchId, options) {
    const { entry, ledger, hits, base, warnings } = await evaluate(orchId, options);
    if (!entry || entry.archivedAt) return [];
    const before = stopsOf(ledger), fresh = hits.filter(hit => !before.some(stop => stop.id === hit.id)), ended = before.filter(stop => !hits.some(hit => hit.id === stop.id));
    // A stop that still holds keeps its start time, and takes the reason from this look so the line cites the window that is full now.
    const kept = before.filter(stop => hits.some(hit => hit.id === stop.id)).map(stop => {
      const hit = hits.find(item => item.id === stop.id);
      if (stop.rule === hit.rule && stop.label === hit.label && (hit.resetsAt ?? stop.resetsAt) === stop.resetsAt) return stop;
      return { ...stop, rule: hit.rule, label: hit.label, ...(hit.resetsAt ? { resetsAt: hit.resetsAt } : {}) };
    });
    const next = [...kept, ...fresh.map(hit => ({ ...hit, at: now() }))];
    if (fresh.length || ended.length || kept.some(stop => !before.includes(stop)) || JSON.stringify(base) !== JSON.stringify(ledger.limit?.base ?? {})) await store.mutate(orchId, draft => { draft.limit = { base, stops: next }; });
    for (const stop of fresh) {
      const hit = ledger.runners.filter(runner => runner.state === 'live' && covers(stop, runner));
      for (const runner of hit) { const chat = host.chat(runner.projectId, runner.chatId); if (chat && BUSY.includes(chat.state().status)) await chat.interrupt().catch(() => {}); }
      await store.journal(orchId, { kind: 'limit_stop', id: stop.id, scope: stop.scope, rule: stop.rule });
      host.note(orchId, `limit\0${stop.id}`, `a spending rule was reached: ${stop.rule}${stop.scope === 'all' ? '' : ` on account ${stop.scope}`}. ${hit.length ? `${hit.length} runner${hit.length === 1 ? ' was' : 's were'} stopped` : 'No runner was working there'}, and ${stop.scope === 'all' ? 'no runner' : 'no runner on that account'} takes work until it no longer holds${stop.resetsAt ? ` (the window resets at ${iso(stop.resetsAt)})` : ''}. Move the work to another agent or account (usage shows them), queue it for the reset (queue_add), or tell the user in one line what waits; only the user can raise a limit or allow credit.`);
      host.changed([{ kind: 'usage', orchId, title: entry.title, reason: 'limit', detail: stop.label }]);
    }
    for (const stop of ended) {
      await store.journal(orchId, { kind: 'limit_clear', id: stop.id, scope: stop.scope, rule: stop.rule });
      host.note(orchId, `limit\0${stop.id}`, `the spending rule "${stop.rule}"${stop.scope === 'all' ? '' : ` on account ${stop.scope}`} no longer holds: runners${stop.scope === 'all' ? '' : ' on that account'} take work again.`);
    }
    for (const { name, item, level } of warnings) {
      const at = item.resetsAt > now() ? `, resets at ${iso(item.resetsAt)}` : '';
      host.note(orchId, `usage\0${name}:${item.key}`, `the ${item.label ?? item.key} plan window of account ${name} is ${Math.round(item.percent)}% used${at}. From here spend by what is left: start no runner on a stronger model or a higher effort than its task needs (a window this full is not the place for opus, fable or xhigh), keep fewer runners working at once, and have runners use the cheapest model for reading and collecting. When the rest of the work will not fit, tell the user in one line and queue what can wait for the reset (queue_add when_reset). Only the user can change what is allowed.${level >= 90 ? ' This window is nearly used up: start only what cannot wait.' : ''}`);
    }
    if (ended.length && !fresh.length) host.changed();
    return next;
  }

  const api = {
    // usage, the tool: every account an orchestrator could start a runner on.
    async usage(orchId, args = {}) {
      if (args.agent !== undefined && !AGENTS.includes(args.agent)) throw fault('INVALID_INPUT', `"agent" must be one of ${AGENTS.join(', ')}.`);
      const stops = stopsOf(await store.ledger(orchId)), list = host.accounts() ?? {}, out = [];
      for (const agent of args.agent ? [args.agent] : AGENTS) for (const account of (list[agent]?.accounts ?? []).filter(item => host.allowedAccount?.(agent, item.id) ?? true)) {
        const allowed = permission(agent, account.id), paid = account.kind === 'key', stop = stops.filter(item => item.scope === key(agent, account.id) || item.scope === 'all');
        const line = { agent, account: account.id, name: clip(account.label ?? account.id, 60), ...(list[agent].defaultId === account.id && { default: true }), billing: paid ? 'api key (every use is credit)' : 'subscription' };
        if (paid) Object.assign(line, { credit: allowed.allow ? { allowed: true, ...(allowed.capUsd > 0 && { capUsd: allowed.capUsd, spentUsd: Math.round(await keySpend(agent, account.id) * 100) / 100 }) } : { allowed: false } });
        else {
          const reading = await read(agent, account.id, args.fresh === true), extra = creditUsed(reading);
          // The provider limits how often it is asked: after a refusal or a timeout the last good reading comes back, in the same shape. Said here,
          // it is not taken for the present (measured: the orchestrator judged by numbers that were lower than the real use).
          const old = reading.readAt ? Math.max(0, Math.round((now() - reading.readAt) / 60_000)) : null, stale = Boolean(reading.error) && Boolean(reading.windows?.length);
          Object.assign(line, { ...(reading.plan && { plan: reading.plan }), windows: (reading.windows ?? []).map(item => ({ window: item.label ?? item.key, key: item.key, usedPercent: item.percent, leftPercent: Math.max(0, 100 - item.percent), ...(item.resetsAt && { resetsAt: iso(item.resetsAt), resetsInMinutes: Math.max(0, Math.round((item.resetsAt - now()) / 60_000)) }) })),
            credit: { allowed: allowed.allow, ...(allowed.allow && allowed.capUsd > 0 && { capUsd: allowed.capUsd }), ...(extra !== null && { spentUsd: extra }) }, ...(reading.error && { error: clip(reading.error, 200) }), ...(old !== null && old >= 1 && { readMinutesAgo: old }),
            ...(stale && { stale: true, note: `these numbers are ${old === null ? 'older' : `${old} minutes old`}: the provider did not answer this time (${clip(reading.error, 80)}), so the real use is at least this high and may be higher` }),
            ...(!reading.windows?.length && !reading.error && { note: 'no plan numbers are known for this account' }) });
        }
        // The usage panel prints this under the percent bars, so it is the user's label (the window and the percent), not the English rule.
        if (stop.length) line.stopped = stop.map(item => item.label ?? item.rule);
        out.push(line);
      }
      const limit = (await store.config(orchId)).limit ?? null;
      return { accounts: out, ...(limit && { limits: limit }), ...(stops.length && { stops: stops.map(stop => ({ scope: stop.scope, rule: stop.rule, since: iso(stop.at), ...(stop.resetsAt && { resetsAt: iso(stop.resetsAt) }) })) }),
        note: 'Only the accounts the user allowed for runners are listed (Settings, Orchestration mode); no other one can be used. Spread the work over them by what is left: prefer the account with the most plan left and the furthest reset, and keep one that is nearly used up for later. Start a runner only where something is left. Where "credit.allowed" is false, never plan on going past the plan (and never use an API key account): the user allows credit per account in Settings. A used-up account: take another one, or queue the work for its reset (queue_add when_reset).' };
    },
    // Before a runner is started on or sent work on an account: refused while a stop covers it, and on an API key the user did not allow.
    async allow(orchId, { agent, account }) {
      if (kindOf(agent, account) === 'key' && !permission(agent, account).allow) throw fault('CREDIT_NOT_ALLOWED', `The ${agent} account "${account}" is an API key: every use of it is paid credit, and the user has not allowed credit on it. Use another account (usage lists them), or ask the user; they allow it per account in Settings.`, 403);
      const stops = await settle(orchId, { force: true, also: { agent, id: account } }), stop = stops.find(item => item.scope === 'all' || item.scope === key(agent, account));
      if (stop) throw fault('SPEND_LIMIT', `A spending rule holds: ${stop.rule}${stop.scope === 'all' ? ' (for this orchestrator as a whole)' : ` on account ${stop.scope}`}${stop.resetsAt ? `; the window resets at ${iso(stop.resetsAt)}` : ''}. Use another agent or account (usage), queue the work for the reset (queue_add), or tell the user what waits. Only the user can raise the limit or allow credit.`, 409);
    },
    // The chat's own check before a message is taken (chat.js `guard`): a runner that a stop covers takes none, whoever sends it.
    async guard(orchId, runnerId) {
      const ledger = await store.ledger(orchId).catch(() => null), runner = ledger?.runners.find(item => item.id === runnerId), stop = runner && stopsOf(ledger).find(item => covers(item, runner));
      if (stop) throw fault('SPEND_LIMIT', `오케스트레이터의 사용 제한(${stop.label ?? stop.rule})에 도달해 이 러너에게 보낼 수 없습니다.${stop.resetsAt ? ' 한도 창이 초기화되면 다시 보낼 수 있습니다.' : ''}`, 409);
    },
    // What the board shows: the rules, and what is stopped by which.
    async view(orchId) {
      const ledger = await store.ledger(orchId), list = host.accounts() ?? {};
      const named = stop => { if (stop.scope === 'all') return stop; const at = stop.scope.indexOf(':'), agent = stop.scope.slice(0, at), id = stop.scope.slice(at + 1); return { ...stop, agent, name: clip(list[agent]?.accounts.find(item => item.id === id)?.label ?? id, 60) }; };
      return { limit: (await store.config(orchId)).limit ?? null, stops: stopsOf(ledger).map(named) };
    },
    check: settle,
    // Now and then while runners are live, and for orchestrators that are stopped (a stop ends by itself when its window resets).
    async tick() {
      for (const entry of await store.list()) {
        if (entry.archivedAt) continue;
        const ledger = await store.ledger(entry.id);
        if (!stopsOf(ledger).length && !ledger.runners.some(item => item.state === 'live')) continue;
        const working = ledger.runners.some(item => item.state === 'live' && BUSY.includes(host.chat(item.projectId, item.chatId)?.state().status));
        await settle(entry.id, { force: working }).catch(() => {});
      }
    }
  };

  defineTool({ name: 'usage', roles: ['orchestrator'], annotations: { readOnlyHint: true },
    description: 'What is left to spend: every account of every agent with its plan windows (used and left percent, when each resets), whether credit beyond the plan may be spent there and up to how much, and which of your spending rules hold right now ("stops"). An API key account is credit only. Look here before choosing the agent and account of a runner, and when a notice says a rule was reached. agent: one agent only. fresh: read the provider again instead of the last reading (use sparingly).',
    inputSchema: { type: 'object', properties: { agent: { type: 'string', enum: AGENTS }, fresh: { type: 'boolean' } }, additionalProperties: false },
    run: (caller, args) => api.usage(caller.orch, args) });
  return api;
}
