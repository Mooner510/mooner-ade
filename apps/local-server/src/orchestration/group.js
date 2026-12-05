// What an orchestrator and all its runners have used together (docs/ORCHESTRATOR.md): the figures its Chat status line shows. The cost covers the
// orchestrator's own chat and every runner it started (retired ones too: they were spent); tokens are summed over all models and also listed per model.
const KINDS = ['input', 'output', 'cacheRead', 'cacheCreate'];
const num = value => Number.isFinite(value) && value > 0 ? value : 0;
const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheCreate: 0 });
const add = (into, tokens) => { for (const kind of KINDS) into[kind] += num(tokens?.[kind]); return into; };

/** @param own the orchestrator chat's state ({ costUsd, tokens, model }), @param members [{ runner (ledger line), state (live chat state or undefined) }] */
export function groupTotals(agent, own, members) {
  const total = zero(), models = new Map();
  let costUsd = num(own?.costUsd);
  const take = (kind, model, tokens, cost) => {
    add(total, tokens);
    const key = `${kind}\0${model || ''}`, row = models.get(key) ?? { agent: kind, model: model || null, tokens: zero(), costUsd: 0, chats: 0 };
    add(row.tokens, tokens); row.costUsd += cost; row.chats += 1; models.set(key, row);
  };
  take(agent, own?.model, own?.tokens, num(own?.costUsd));
  for (const { runner, state } of members) {
    const cost = Math.max(num(runner.costUsd), num(state?.costUsd));
    costUsd += cost;
    take(runner.agent, state?.model ?? runner.model, state?.tokens ?? runner.tokens, cost);
  }
  const list = [...models.values()].filter(row => KINDS.some(kind => row.tokens[kind] > 0) || row.costUsd > 0).sort((a, b) => KINDS.reduce((s, k) => s + b.tokens[k] - a.tokens[k], 0));
  const ownCostUsd = num(own?.costUsd);
  return { costUsd, ownCostUsd, runnersCostUsd: costUsd - ownCostUsd, tokens: total, models: list, runners: members.length };
}

export function createGroup({ store, host, setTimer = setTimeout, delay = 800 }) {
  const timers = new Map();
  async function compute(orchId) {
    const entry = await store.get(orchId);
    if (!entry || entry.archivedAt) return null;
    const own = await host.ownState(orchId), ledger = await store.ledger(orchId);
    return groupTotals(entry.agent, own, ledger.runners.map(runner => ({ runner, state: host.chat(runner.projectId, runner.chatId)?.state() })));
  }
  return {
    compute,
    // A runner's chat changed: the orchestrator's figures are looked at again, at most once in `delay`.
    touch(orchId) {
      if (!orchId || timers.has(orchId)) return;
      const timer = setTimer(async () => { timers.delete(orchId); try { const view = await compute(orchId); if (view) await host.publish(orchId, view); } catch { /* a figure only */ } }, delay);
      timer?.unref?.(); timers.set(orchId, timer);
    }
  };
}
