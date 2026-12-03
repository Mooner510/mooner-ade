// First-party Claude API list prices, USD per million tokens.
// https://platform.claude.com/docs/en/about-claude/pricing
// [input, output, 5-minute cache write, 1-hour cache write, cache read]
const fable52 = [8, 40, 10, 16, 0.20];
const fable51 = [10, 50, 12.5, 20, 0.25];
const fable5 = [10, 50, 12.5, 20, 1];
const opus = [5, 25, 6.25, 10, 0.50];
const opusLegacy = [15, 75, 18.75, 30, 1.50];
const sonnet = [3, 15, 3.75, 6, 0.30];
const haikuLong = [0.50, 2.50, 0.625, 1, 0.05];
const prices = new Map([
  ['claude-fable-5-2', fable52], ['claude-mythos-5-2', fable52],
  ['claude-fable-5-1', fable51], ['claude-mythos-5-1', fable51],
  ['claude-fable-5', fable5], ['claude-mythos-5', fable5],
  ['claude-opus-5-5', [4, 20, 5, 8, 0.20]], ['claude-opus-5', opus],
  ['claude-opus-4-8', opus], ['claude-opus-4-7', opus], ['claude-opus-4-6', opus], ['claude-opus-4-5', opus],
  ['claude-opus-4-1', opusLegacy], ['claude-opus-4', opusLegacy],
  ['claude-sonnet-5-5', [2, 10, 2.5, 4, 0.10]], ['claude-sonnet-5', [2, 10, 2.5, 4, 0.20]],
  ['claude-sonnet-4-6', sonnet], ['claude-sonnet-4-5', sonnet], ['claude-sonnet-4', sonnet],
  ['claude-haiku-5-5', [0.10, 0.50, 0.125, 0.20, 0.01]], ['claude-haiku-4-5', [1, 5, 1.25, 2, 0.10]],
]);
const fastModels = new Set(['claude-fable-5-2', 'claude-mythos-5-2', 'claude-opus-5-5', 'claude-opus-5']);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const tokenFields = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

export function claudeRequestCost(model, usage) {
  const id = typeof model === 'string' ? model.replace(/\[1m\]$/i, '').replace(/-\d{8}$/, '') : '';
  const rates = prices.get(id);
  if (!rates || !usage || (usage.speed === 'fast' && !fastModels.has(id))) return null;
  const input = count(usage.input_tokens), output = count(usage.output_tokens), read = count(usage.cache_read_input_tokens);
  const write1h = count(usage.cache_creation?.ephemeral_1h_input_tokens);
  const write5m = Math.max(count(usage.cache_creation?.ephemeral_5m_input_tokens), count(usage.cache_creation_input_tokens) - write1h);
  const [inRate, outRate, write5mRate, write1hRate, readRate] =
    id === 'claude-haiku-5-5' && input + read + write5m + write1h > 100_000 ? haikuLong : rates;
  const multiplier = (usage.speed === 'fast' ? 2 : 1) * (usage.inference_geo === 'us' ? 1.1 : 1);
  return multiplier * (input * inRate + output * outRate + write5m * write5mRate + write1h * write1hRate + read * readRate) / 1_000_000;
}

// Stream updates are cumulative per message. Sidechains can outlive the parent result,
// so only finished sidechain requests are retired when Claude reports a new dollar total.
export function claudeLiveCost() {
  const requests = new Map(), streams = new Map(), settled = new Set();
  let enabled = false;
  function record(id, parent, model, usage, finished) {
    if (!id || settled.has(id) || model === '<synthetic>') return;
    const previous = requests.get(id);
    // Assistant blocks can repeat the early usage snapshot even after the final delta.
    const merged = Object.fromEntries(tokenFields.map(key => [key, Math.max(count(previous?.usage[key]), count(usage?.[key]))]));
    merged.cache_creation = {
      ephemeral_5m_input_tokens: Math.max(count(previous?.usage.cache_creation?.ephemeral_5m_input_tokens), count(usage?.cache_creation?.ephemeral_5m_input_tokens)),
      ephemeral_1h_input_tokens: Math.max(count(previous?.usage.cache_creation?.ephemeral_1h_input_tokens), count(usage?.cache_creation?.ephemeral_1h_input_tokens)),
    };
    merged.speed = usage?.speed ?? previous?.usage.speed;
    merged.inference_geo = usage?.inference_geo ?? previous?.usage.inference_geo;
    requests.set(id, { parent, model: model ?? previous?.model, usage: merged, finished: finished || previous?.finished === true });
  }
  return {
    note(raw) {
      if (!enabled) return;
      const parent = raw.parent_tool_use_id ?? '';
      if (raw.type === 'stream_event') {
        const event = raw.event;
        if (event?.type === 'message_start' && event.message?.id) {
          const previousId = streams.get(parent);
          const previous = requests.get(previousId);
          if (previous && previousId !== event.message.id) previous.finished = true;
          streams.set(parent, event.message.id);
          record(event.message.id, parent, event.message.model, event.message.usage, false);
        } else if (event?.type === 'message_delta') record(streams.get(parent), parent, undefined, event.usage, true);
        else if (event?.type === 'message_stop') {
          const request = requests.get(streams.get(parent));
          if (request) request.finished = true;
          streams.delete(parent);
        } else return false;
      } else if (raw.type === 'assistant') {
        const message = raw.message;
        if (message) {
          const id = message.id ?? raw.uuid;
          record(id, parent, message.model, message.usage, streams.get(parent) !== id);
        }
      } else return false;
      return true;
    },
    confirm() {
      for (const [id, request] of requests) if (!request.parent || request.finished) {
        requests.delete(id);
        settled.add(id);
      }
    },
    estimate() {
      let total = 0;
      for (const request of requests.values()) total += claudeRequestCost(request.model, request.usage) ?? 0;
      return total;
    },
    attach(useListPrices, saved) {
      enabled = saved?.enabled ?? useListPrices;
      requests.clear(); streams.clear(); settled.clear();
      for (const [id, request] of saved?.requests ?? []) requests.set(id, request);
      for (const [parent, id] of saved?.streams ?? []) streams.set(parent, id);
      for (const id of saved?.settled ?? []) settled.add(id);
    },
    snapshot: () => ({ enabled, requests: [...requests], streams: [...streams], settled: [...settled] }),
  };
}
