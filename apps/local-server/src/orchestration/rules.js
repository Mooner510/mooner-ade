// The user's standing rules for the orchestrators (docs/ORCHESTRATOR.md, "지속 규칙"): short rules the user set for every orchestrator, whatever the
// project (how to pick a runner's model and effort, how to report, what never to do). One file for all of them, `<dataRoot>/orchestration/rules.json`:
//   { v, rev, rules: [{ id, text, at }], history: [entry] }
// Only the user changes the rules. An orchestrator can only propose a change (inbox.js `rule_propose`): the user sees a card and one click applies it.
// An applied change is kept in `history` with what the rule said before, so it can be taken back:
//   entry { id, op: 'add' | 'edit' | 'remove', rule, before, after, index, beforeRev, afterRev, by: 'user' | 'orchestrator', orch?, reason?, at, state: 'applied' | 'reverted', revertedAt? }
// Taking back works per entry and per rule. A rule has a revision, counted from its applied entries: each applied change moves it one on, taking a change
// back moves it back. An entry can be taken back only while its rule is still at the revision that entry made (`afterRev`): a later change of the same
// rule (by anyone) is a conflict and blocks it until that one is taken back first. An entry for another rule is never in the way.
// Nothing here is a secret store: the rules go into every orchestrator's start prompt as they are, and into the header of every message to a runner.
//   changed()   tells the windows
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { standingRuleLines } from '../../../desktop/builtin-plugins/agent-bus/bus.mjs';
import { fault, serial } from '../files.js';
import { defineTool } from './tools.js';

// `items`, `chars` (one rule), `total` (all rules): what goes into every orchestrator's prompt, so it stays small. `history`: entries kept.
export const RULES = { items: 20, chars: 300, total: 3000, history: 100, reason: 400 };
export const OPS = ['add', 'edit', 'remove'];
const flat = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const shortId = () => randomUUID().replace(/-/g, '').slice(0, 6);

// `agent`: the message is read by an agent (English); otherwise by the user (Korean).
const say = (agent, en, ko) => agent ? en : ko;

function load(file) {
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')), text = value => typeof value === 'string' ? flat(value).slice(0, RULES.chars) : '';
    const rules = (Array.isArray(kept.rules) ? kept.rules : []).filter(item => item && typeof item.id === 'string' && text(item.text)).slice(0, RULES.items).map(item => ({ id: item.id, text: text(item.text), at: Number(item.at) || 0 }));
    const history = (Array.isArray(kept.history) ? kept.history : []).filter(item => item && typeof item.id === 'string' && OPS.includes(item.op) && typeof item.rule === 'string' && Number.isInteger(item.afterRev)).slice(-RULES.history)
      .map(item => ({ ...item, state: item.state === 'reverted' ? 'reverted' : 'applied' }));
    return { rev: Number.isInteger(kept.rev) && kept.rev >= 0 ? kept.rev : 0, rules, history };
  } catch { return { rev: 0, rules: [], history: [] }; }
}

// ADE's notice to a runner that works while the rules change (runners.js rulesChanged), under the chat's secret tag like the other notices.
export const rulesNotice = (tag, standing) => [`[ADE orchestration${tag ? ` #${tag}` : ''}] The user changed their standing rules. This is no new task and no amendment: go on with your work, under these from now on.`, ...standingRuleLines(standing)].join('\n');

export function createRules({ file, changed = () => {}, now = Date.now, newId = shortId }) {
  const state = load(file), write = serial();
  const persist = () => write(async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { await fsp.writeFile(tmp, JSON.stringify({ v: 1, ...state }), { flag: 'wx', mode: 0o600 }); await fsp.rename(tmp, file); }
    finally { await fsp.unlink(tmp).catch(() => {}); }
  });
  const total = rules => rules.reduce((sum, item) => sum + item.text.length, 0);
  const find = id => state.rules.find(item => item.id === id);
  // The revision of a rule: the newest applied change that made it what it is now (0: nothing applied).
  const ruleRev = id => state.history.reduce((rev, item) => item.rule === id && item.state === 'applied' ? Math.max(rev, item.afterRev) : rev, 0);
  const clean = (value, agent) => {
    if (typeof value !== 'string' || value.includes('\0')) throw fault('INVALID_INPUT', say(agent, '"text" must be text.', '규칙을 글로 적으세요.'));
    const text = flat(value);
    if (!text) throw fault('INVALID_INPUT', say(agent, '"text" is empty.', '규칙이 비어 있습니다.'));
    if (text.length > RULES.chars) throw fault('INVALID_INPUT', say(agent, `A rule is up to ${RULES.chars} characters; this one has ${text.length}. Shorten it or split it into rules.`, `규칙 하나는 ${RULES.chars}자까지입니다. (${text.length}자)`));
    return text;
  };
  // What a change would do to the rules as they are now: { op, rule, text, before } or a fault. Used when an orchestrator proposes, and again when the user applies it.
  function check(spec, agent = false) {
    const op = spec?.op;
    if (!OPS.includes(op)) throw fault('INVALID_INPUT', say(agent, `"op" must be one of ${OPS.join(', ')}.`, '규칙 변경 종류가 올바르지 않습니다.'));
    if (op === 'add') {
      const text = clean(spec.text, agent);
      if (state.rules.length >= RULES.items) throw fault('RULES_FULL', say(agent, `The user already has ${RULES.items} rules, the most there are. Propose editing or removing one instead.`, `규칙은 ${RULES.items}개까지입니다.`), 409);
      if (total(state.rules) + text.length > RULES.total) throw fault('RULES_FULL', say(agent, `The rules hold ${total(state.rules)} of ${RULES.total} characters and this does not fit. Propose a shorter rule, or an edit or a removal that makes room.`, `규칙 전체는 ${RULES.total}자까지입니다.`), 409);
      if (state.rules.some(item => item.text.toLowerCase() === text.toLowerCase())) throw fault('DUPLICATE', say(agent, 'The rules already say this.', '이미 같은 규칙이 있습니다.'), 409);
      return { op, text, before: '' };
    }
    const rule = typeof spec.rule === 'string' ? find(spec.rule.trim()) : undefined;
    if (!rule) throw fault('NOT_FOUND', say(agent, 'No such rule. rules_read lists them with their ids.', '그 규칙이 이미 없습니다.'), 404);
    if (op === 'remove') return { op, rule: rule.id, before: rule.text };
    const text = clean(spec.text, agent);
    if (text === rule.text) throw fault('INVALID_INPUT', say(agent, 'The rule already says this.', '규칙이 이미 이렇게 적혀 있습니다.'), 409);
    if (total(state.rules) - rule.text.length + text.length > RULES.total) throw fault('RULES_FULL', say(agent, `The rules hold ${total(state.rules)} of ${RULES.total} characters and this does not fit.`, `규칙 전체는 ${RULES.total}자까지입니다.`), 409);
    return { op, rule: rule.id, text, before: rule.text };
  }
  const label = item => `${item.by === 'user' ? '사용자' : item.orch || '오케스트레이터'}의 ${{ add: '추가', edit: '수정', remove: '삭제' }[item.op]}`;
  // How to take an entry back: what it would do, or why it cannot.
  function plan(item) {
    if (item.state !== 'applied') return { error: '이미 되돌렸습니다.' };
    if (ruleRev(item.rule) !== item.afterRev) {
      const later = state.history.filter(other => other.rule === item.rule && other.state === 'applied' && other.afterRev > item.afterRev).sort((a, b) => a.afterRev - b.afterRev)[0];
      return { error: `이후의 변경(${later ? label(later) : '다른 변경'})이 같은 규칙을 바꿔서 되돌릴 수 없습니다. 그 변경을 먼저 되돌리세요.` };
    }
    const rule = find(item.rule), others = state.rules.filter(other => other.id !== item.rule);
    if (item.op === 'add') return rule ? { undo: () => { state.rules = others; } } : { error: '이 규칙이 이미 없습니다.' };
    if (item.op === 'edit') {
      if (!rule) return { error: '이 규칙이 이미 없습니다.' };
      if (total(others) + item.before.length > RULES.total) return { error: `규칙 전체가 ${RULES.total}자를 넘어 되돌릴 수 없습니다.` };
      return { undo: () => { rule.text = item.before; rule.at = now(); } };
    }
    if (rule) return { error: '이 규칙이 이미 있습니다.' };
    if (state.rules.length >= RULES.items) return { error: `규칙이 ${RULES.items}개로 가득 차서 되돌릴 수 없습니다.` };
    if (total(state.rules) + item.before.length > RULES.total) return { error: `규칙 전체가 ${RULES.total}자를 넘어 되돌릴 수 없습니다.` };
    return { undo: () => { state.rules.splice(Math.min(item.index, state.rules.length), 0, { id: item.rule, text: item.before, at: now() }); } };
  }
  // The newest applied entry of each rule is what taking back depends on: never the one trimmed away.
  function trim() {
    if (state.history.length <= RULES.history) return;
    const heads = new Set();
    for (const id of new Set(state.history.map(item => item.rule))) heads.add(state.history.filter(item => item.rule === id && item.state === 'applied').sort((a, b) => b.afterRev - a.afterRev)[0]);
    let extra = state.history.length - RULES.history;
    state.history = state.history.filter(item => { if (extra > 0 && !heads.has(item)) { extra--; return false; } return true; });
  }

  const api = {
    get: id => find(id),
    // What overview tells an orchestrator: whether the rules changed since its prompt was made.
    brief: () => ({ rev: state.rev, count: state.rules.length }),
    // What goes into the header of every message to a runner (agent-bus standingRuleLines): the applied rules as they are now.
    standing: () => ({ rev: state.rev, rules: state.rules.map(item => item.text) }),
    // What an orchestrator reads (rules_read).
    read: () => ({ rev: state.rev, rules: state.rules.map(({ id, text }) => ({ id, text })), limits: RULES }),
    // The start of an orchestrator's prompt: the rules as they are now, with the revision (overview "rules.rev" says when they changed since).
    text() {
      if (!state.rev && !state.rules.length) return '';
      return [`# The user's standing rules (rev ${state.rev})`, 'These are the user\'s own, for every orchestrator and every project. Follow them over your own defaults, except where the user says otherwise in their newer message.',
        ...(state.rules.length ? state.rules.map(item => `- [${item.id}] ${item.text}`) : ['(none now)'])].join('\n');
    },
    // What the window shows: the rules, and the changes with whether each can be taken back (`blocked` says why not).
    view() {
      const entries = [...state.history].reverse().slice(0, RULES.history).map(item => ({ id: item.id, op: item.op, rule: item.rule, before: item.before, after: item.after, by: item.by, ...(item.orch && { orch: item.orch }), ...(item.reason && { reason: item.reason }), at: item.at, state: item.state, ...(item.revertedAt && { revertedAt: item.revertedAt }),
        ...(item.state === 'applied' && (() => { const found = plan(item); return found.error ? { blocked: found.error } : {}; })()) }));
      return { rev: state.rev, rules: state.rules.map(item => ({ ...item })), history: entries, limits: RULES };
    },
    check,
    // Applies a change the user chose (their own edit, or the card they pressed). `by`: { by: 'user' } or { by: 'orchestrator', orch: its name, reason }.
    async change(spec, who) {
      const found = check(spec, false), id = found.rule ?? (() => { let made = newId(); while (find(made) || state.history.some(item => item.rule === made)) made = newId(); return made; })();
      const index = found.op === 'add' ? state.rules.length : state.rules.findIndex(item => item.id === id), before = found.before;
      const rev = ruleRev(id);
      if (found.op === 'add') state.rules.push({ id, text: found.text, at: now() });
      else if (found.op === 'edit') { const rule = find(id); rule.text = found.text; rule.at = now(); }
      else state.rules = state.rules.filter(item => item.id !== id);
      const entry = { id: newId(), op: found.op, rule: id, before, after: found.op === 'remove' ? '' : found.text, index, beforeRev: rev, afterRev: rev + 1, by: who?.by === 'orchestrator' ? 'orchestrator' : 'user',
        ...(who?.orch && { orch: flat(who.orch).slice(0, 80) }), ...(who?.reason && { reason: flat(who.reason).slice(0, RULES.reason) }), at: now(), state: 'applied' };
      state.history.push(entry); state.rev++; trim();
      await persist();
      changed();
      return { entry: entry.id, rule: id, rev: state.rev };
    },
    // Takes one change back: only that change, and only while no later change of the same rule is in the way.
    async revert(entryId) {
      const item = state.history.find(other => other.id === entryId);
      if (!item) throw fault('NOT_FOUND', '변경을 찾을 수 없습니다.', 404);
      const found = plan(item);
      if (found.error) throw fault('CONFLICT', found.error, 409);
      found.undo();
      Object.assign(item, { state: 'reverted', revertedAt: now() });
      state.rev++;
      await persist();
      changed();
      return { rev: state.rev };
    }
  };

  defineTool({ name: 'rules_read', roles: ['orchestrator'], annotations: { readOnlyHint: true },
    description: 'Read the user\'s standing rules: short rules they keep for every orchestrator and project (how to pick a runner\'s model and effort, how to report, what never to do), each with its id. Your start prompt already lists them with a revision; read again when overview "rules.rev" is another number. You cannot edit them: propose a change with rule_propose.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, run: () => api.read() });
  return api;
}
