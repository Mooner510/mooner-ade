// The orchestrator's rules (docs/ORCHESTRATOR.md): what the orchestrator chat's tools do, and the automatic mode that watches the other chats.
// No I/O of its own: `api(action, input)` is the local server (chat/peers, orchestrator/overview, orchestrator/read, chat/open, chat/send),
// `notify(title, body)` a desktop notification. The facts (what looks wrong with each chat) come from the server's orchestrator/overview.
import { randomUUID } from 'node:crypto';
import { formatMessage } from '../agent-bus/bus.mjs';

export class OrchestratorError extends Error {
  constructor(message, code = 'ORCHESTRATOR_ERROR') { super(message); this.code = code; }
}
import { chatOptions } from '../agent-options.mjs';
const AGENTS = ['claude', 'codex', 'cursor'];
const oneLine = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const HISTORY = 30, BATCH_MS = 60_000, MAX_PENDING = 30, FINISH_GAP_MS = 10 * 60_000, REPORT_CAP = 30, CHAT_REPORT_CAP = 6;
const LABEL = { approval: 'waits for an approval', question: 'asked the user a question', stalled: 'has shown no activity for a while in a running turn', limit: 'was stopped by a usage limit', error: 'ended its last turn with an error', uncommitted: 'finished but left uncommitted changes', unpushed: 'finished but has commits that are not pushed' };
// Approvals and questions are the user's alone (the orchestrator may not answer them), and the panel and ADE's own alerts already show them: waking
// the orchestrator for them would only spend a turn.
const WATCHED = Object.keys(LABEL).filter(flag => flag !== 'approval' && flag !== 'question');

// One agent's usage reading in the few fields routing needs: each plan window's use and reset, or why there is none (not signed in, an API key).
export function usageLine(provider, reading) {
  const windows = (Array.isArray(reading?.windows) ? reading.windows : []).filter(item => Number.isFinite(Number(item?.percent)))
    .map(item => ({ window: String(item.key ?? item.label ?? ''), percent: Math.round(Number(item.percent)), ...(item.resetsAt && { resetsAt: new Date(item.resetsAt).toISOString() }) }));
  return { provider, ...(reading?.plan && { plan: oneLine(reading.plan, 40) }), windows, ...(reading?.error && { error: oneLine(reading.error?.message ?? reading.error, 200) }), ...(!windows.length && !reading?.error && reading?.note && { note: oneLine(reading.note, 200) }) };
}

export function createOrchestrator({ api, notify = () => {}, now = Date.now, onChange = () => {} }) {
  const history = [], seen = new Set(), pending = [], wakes = [], nudged = new Map(); // nudged: chat key -> when it was last asked to finish
  // Reports of work the orchestrator handed out: queued per orchestrator chat, the chats' statuses at the last tick per project, the projects
  // to look at once more, and when each chat was last reported.
  const reports = [], statuses = new Map(), again = new Set(), reported = [];
  let batchSince = 0, ticking = false;
  const record = (what, chat, detail = '') => { history.push({ at: now(), what, chat: chat ? { id: chat.id, agent: chat.agent, title: chat.title ?? '' } : null, detail: oneLine(detail, 160) }); if (history.length > HISTORY) history.shift(); onChange(); };

  // The calling chat must be the orchestrator the user appointed (the role comes from the chat's own record; the agent cannot claim it).
  async function orchestrator(self) {
    if (!self || !AGENTS.includes(self.agent) || !self.chatId || !self.projectId) throw new OrchestratorError('This tool only works inside an ADE chat tab.', 'NOT_A_CHAT');
    const peers = await api('chat/peers', { projectId: self.projectId });
    const me = (Array.isArray(peers) ? peers : []).find(peer => peer.id === self.chatId && peer.projectId === self.projectId);
    if (me?.role !== 'orchestrator') throw new OrchestratorError('Only the orchestrator chat of this project can use these tools. The user opens it from the new tab menu (오케스트레이터).', 'NOT_ORCHESTRATOR');
    return { me, peers };
  }
  const isOrchestrator = async self => { try { await orchestrator(self); return true; } catch { return false; } };
  function find(token, peers) {
    const wanted = oneLine(token, 200), lower = wanted.toLowerCase();
    if (!wanted) throw new OrchestratorError('Name a chat (id, title or agent from agents_overview).', 'INVALID_INPUT');
    for (const match of [peer => peer.id === wanted, peer => wanted.length >= 4 && peer.id.startsWith(wanted), peer => peer.tabId === wanted, peer => peer.title && peer.title.toLowerCase() === lower, peer => peer.agent === lower]) {
      const found = peers.filter(match);
      if (found.length === 1) return found[0];
      if (found.length > 1) throw new OrchestratorError(`"${wanted}" matches more than one chat. Use the id from agents_overview.`, 'AMBIGUOUS');
    }
    throw new OrchestratorError(`No open chat matches "${wanted}".`, 'NOT_FOUND');
  }
  // A message from the orchestrator chat, written as the agent bus writes it (the receiver's secret tag, the delegation line, the user's quotes),
  // to an idle chat (or into a working Claude/Codex turn).
  async function deliver(from, target, text) {
    const working = target.status === 'working' || target.status === 'attention';
    if (working && target.agent === 'cursor') return 'busy';
    await api('chat/send', { projectId: target.projectId, id: target.id, text: formatMessage({ from, to: target, text, now: now() }), ...(working && { steer: true }) });
    return 'sent';
  }

  const tools = {
    // The AI gets the recent requests only (read_agent has the rest): every call of the tool is read in full by the orchestrator's model.
    async overview(self) { await orchestrator(self); const view = await api('orchestrator/overview', { projectId: self.projectId }); return view && Array.isArray(view.requests) ? { ...view, requests: view.requests.slice(0, 15) } : view; },
    async read(self, { chat, limit } = {}) {
      const { peers } = await orchestrator(self), target = find(chat, peers);
      return { chat: { id: target.id, agent: target.agent, title: target.title }, ...await api('orchestrator/read', { projectId: target.projectId, id: target.id, ...(Number.isInteger(limit) && { limit }) }) };
    },
    // A new chat tab in the user's window, with the task as its first message.
    async open(self, { agent = 'claude', task, model, effort } = {}) {
      const { me } = await orchestrator(self);
      if (!AGENTS.includes(agent)) throw new OrchestratorError('"agent" must be claude, codex or cursor.', 'INVALID_INPUT');
      const picked = chatOptions(agent, { model, effort });
      if (picked.error) throw new OrchestratorError(picked.error, 'INVALID_INPUT');
      const text = typeof task === 'string' ? task.trim() : '';
      if (!text) throw new OrchestratorError('"task" is empty.', 'INVALID_INPUT');
      if (text.length > 8000) throw new OrchestratorError('The task is longer than 8000 characters. Write the details to a file and send its path.', 'TOO_LONG');
      const id = randomUUID();
      await api('chat/open', { projectId: self.projectId, id, agent, show: true, background: true, ...picked });
      const target = (await api('chat/peers', { projectId: self.projectId })).find(peer => peer.id === id);
      if (!target) throw new OrchestratorError('The new chat did not open.', 'NOT_FOUND');
      await deliver(me, target, text);
      record('open', target, text);
      return { id, agent, status: 'sent', note: 'The chat opened as a tab in the user\'s window and got the task. End your turn now; do not wait for it. ADE sends you an "[ADE orchestrator]" message when it is done or needs the user.' };
    },
    // The settings' "finish your work" request (commit, push, PR or report) to a chat that stopped short of it.
    async finish(self, { chat } = {}) {
      const { me, peers } = await orchestrator(self), target = find(chat, peers);
      const agent = (await api('orchestrator/overview', { projectId: target.projectId })).agents.find(item => item.id === target.id);
      const text = agent?.finish ?? 'Please finish your task: commit and push your own working branch following this project\'s rules, then reply with what you did.';
      const status = await deliver(me, target, text);
      record('finish', target, status);
      return { chat: target.id, status, sent: text };
    },
    // Each agent's plan usage (usage/status, cached a few minutes by the server) and the user's rule for new chats, so open_agent can pick an agent
    // with room left and spread the work instead of piling it on one.
    async usage(self) {
      await orchestrator(self);
      const [readings, view] = await Promise.all([
        Promise.all(AGENTS.map(provider => api('usage/status', { projectId: self.projectId, provider }).then(reading => usageLine(provider, reading), error => ({ provider, error: oneLine(error?.message ?? error, 200) })))),
        api('orchestrator/overview', { projectId: self.projectId }).catch(() => null)
      ]);
      const counts = {};
      for (const agent of view?.agents ?? []) if (agent.role !== 'orchestrator') { const count = counts[agent.agent] ??= { open: 0, working: 0 }; count.open++; if (agent.status === 'working') count.working++; }
      return { agents: readings.map(line => ({ ...line, chats: counts[line.provider] ?? { open: 0, working: 0 } })), rule: view?.settings?.agents ?? '' };
    },
    notify(self, { title, body } = {}) { return orchestrator(self).then(() => { notify(oneLine(title, 100) || '오케스트레이터', oneLine(body, 300)); record('notify', null, title); return { shown: true }; }); }
  };

  // ---- reports: a chat the orchestrator gave work to is back ----
  // The orchestrator never waits for a chat it handed work to (open_agent, agent_bus send_message): it ends its turn, and ADE wakes it with an
  // "[ADE orchestrator]" message when that chat's turn ends or the chat needs the user. Manual or automatic mode alike, since the orchestrator
  // asked for the work itself. Once per turn of that chat and state; at most REPORT_CAP an hour and CHAT_REPORT_CAP an hour for one chat.
  function collectReports(orch, view, quiet) {
    for (const agent of view.agents ?? []) {
      if (agent.role === 'orchestrator' || agent.turnBy !== 'orchestrator') continue;
      const kind = agent.status === 'attention' ? 'needs' : agent.status === 'idle' && agent.turnState && agent.turnState !== 'working' ? 'done' : '';
      if (!kind) continue;
      const chatKey = `${agent.projectId}:${agent.id}`, key = `report:${chatKey}:${agent.turnAt ?? 0}:${kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // The first look at a project only learns what is already there: a turn that ended before ADE started is not news.
      if (quiet) continue;
      const lately = reported.filter(item => now() - item.at < 3_600_000);
      if (lately.length >= REPORT_CAP || lately.filter(item => item.chat === chatKey).length >= CHAT_REPORT_CAP) continue;
      reported.push({ at: now(), chat: chatKey });
      const what = kind === 'needs' ? 'needs the user (an approval or a question).' : `finished its turn (${agent.turnState}).`;
      const said = agent.lastAnswer?.text ? ` Its last answer: "${oneLine(agent.lastAnswer.text, 300).replaceAll('"', "'")}"` : '';
      reports.push({ orch, agent, line: `- ${agent.agent} chat "${oneLine(agent.title, 60) || agent.id.slice(0, 8)}" (id ${agent.id}) ${what}${said}` });
    }
  }
  async function sendReports(orch) {
    const mine = reports.filter(item => item.orch.id === orch.id && item.orch.projectId === orch.projectId);
    if (!mine.length || (orch.agent === 'cursor' && orch.status !== 'idle')) return;
    const text = ['[ADE orchestrator] A chat you gave work to is back (not a message from the user):', ...mine.map(item => item.line),
      'Report the outcome to the user (read_agent for more). Questions and approvals are the user\'s: tell the user, never answer them yourself.'].join('\n');
    try {
      await api('chat/send', { projectId: orch.projectId, id: orch.id, text, ...(orch.status !== 'idle' && { steer: true }) });
      for (const item of mine) { reports.splice(reports.indexOf(item), 1); record('report', item.agent, item.agent.turnState ?? item.agent.status); }
    } catch { /* busy: the next tick tries again */ }
  }

  // ---- automatic mode: every tick looks at each project that has an orchestrator chat ----
  // Uncommitted or unpushed work gets the settings' finish request at once (no orchestrator turn needed, unless the setting is "report");
  // everything else new is collected for a minute and handed to the orchestrator chat as one "[ADE orchestrator]" message.
  // Each finding is acted on once per request the user made in that chat; the hourly cap counts everything sent.
  // In manual mode a tick reads only the chats' statuses, and builds an overview only for a project where a status changed (and once more on the
  // tick after, for a chat that came and went in between). Resolves false when nothing needs a quick look again, so the host can look less often.
  async function tick() {
    if (ticking) return true;
    ticking = true;
    try {
      // Manual mode: the setting saved as anything but auto. An answer without settings leaves it to each overview.
      const saved = await api('settings/get', {}).catch(() => null);
      const auto = !saved?.settings || saved.settings.orchestrator?.auto === true;
      const all = await api('chat/peers', { scope: 'all' }), list = Array.isArray(all) ? all : [];
      let busy = false;
      for (const orch of list.filter(peer => peer.role === 'orchestrator')) {
        const mates = list.filter(peer => peer.projectId === orch.projectId);
        const seenNow = mates.map(peer => `${peer.id}:${peer.status}`).sort().join(','), before = statuses.get(orch.projectId);
        const changed = before !== seenNow || again.has(orch.projectId);
        statuses.set(orch.projectId, seenNow);
        if (before !== seenNow && before !== undefined) again.add(orch.projectId); else again.delete(orch.projectId);
        busy ||= mates.some(peer => peer.status === 'working');
        if (auto || changed) {
          const view = await api('orchestrator/overview', { projectId: orch.projectId });
          if (view) collectReports(orch, view, before === undefined);
          if (auto && view?.settings?.auto) await watch(orch, view, list);
        }
        await sendReports(orch);
      }
      // ponytail: the whole set is dropped past 2000 keys (a finding may then be reported once more); keep keys per chat if that gets noisy.
      if (seen.size > 2000) seen.clear();
      return auto || busy || reports.length > 0 || again.size > 0;
    } finally { ticking = false; }
  }

  // Automatic mode for one orchestrator's project (`list`: every open chat, from chat/peers).
  async function watch(orch, view, list) {
    const cap = view.settings.hourlyCap, room = () => cap - wakes.filter(at => now() - at < 3_600_000).length;
    for (const agent of view.agents) {
      if (agent.role === 'orchestrator') continue;
      for (const flag of agent.flags.filter(item => WATCHED.includes(item))) {
        // Once per turn of that chat. The turn a finish request itself started (it opens within seconds of being sent, either side of the send's
        // own clock) is not asked again, and a chat is asked to finish at most once in ten minutes whatever happens.
        const chatKey = `${agent.projectId}:${agent.id}`, key = `${chatKey}:${flag}:${agent.turnAt ?? 0}`, asked = nudged.get(chatKey);
        if (seen.has(key)) continue;
        if ((flag === 'uncommitted' || flag === 'unpushed') && asked !== undefined) {
          if (Math.abs((agent.turnAt ?? 0) - asked) < 30_000) { seen.add(key); continue; }
          if (now() - asked < FINISH_GAP_MS) continue;
        }
        const target = list.find(peer => peer.id === agent.id && peer.projectId === agent.projectId);
        if ((flag === 'uncommitted' || flag === 'unpushed') && view.settings.done !== 'report' && agent.finish && target) {
          if (room() <= 0) continue;
          const sentAt = now();
          if (await deliver(orch, target, agent.finish).catch(() => 'failed') === 'sent') { seen.add(key); nudged.set(chatKey, sentAt); wakes.push(sentAt); record('finish', agent, flag); }
          continue;
        }
        seen.add(key);
        if (pending.length < MAX_PENDING) pending.push({ orch, line: `- ${agent.agent} chat "${oneLine(agent.title, 60) || agent.id.slice(0, 8)}" (id ${agent.id}) ${LABEL[flag]}.${agent.lastRequest ? ` The user had asked: "${oneLine(agent.lastRequest.text, 160).replaceAll('"', "'")}"` : ''}` });
        if (!batchSince) batchSince = now();
      }
    }
    // One message per orchestrator chat, once the batch has gathered for a minute and the cap allows it.
    const mine = pending.filter(item => item.orch.id === orch.id);
    if (mine.length && now() - batchSince >= BATCH_MS && room() > 0 && (orch.status === 'idle' || orch.agent !== 'cursor')) {
      const text = ['[ADE orchestrator] ADE noticed this in the other chats (not a message from the user):', ...mine.map(item => item.line), 'Look into each with read_agent and act within your delegation; report what needs the user to the user.'].join('\n');
      try {
        await api('chat/send', { projectId: orch.projectId, id: orch.id, text, ...(orch.status !== 'idle' && { steer: true }) });
        wakes.push(now()); record('wake', orch, `${mine.length}건`);
        for (const item of mine) pending.splice(pending.indexOf(item), 1);
        if (!pending.length) batchSince = 0;
      } catch { /* busy: the next tick tries again */ }
    }
  }

  return { ...tools, isOrchestrator, tick, snapshot: () => ({ history: history.map(entry => ({ ...entry })), pending: pending.length }) };
}
