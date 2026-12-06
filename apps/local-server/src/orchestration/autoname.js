// An orchestrator still on its default name ("오케스트레이터 N") is named after the user's first message (docs/ORCHESTRATOR.md, "이름"): the chat's own
// title (the agent's short title, else the first message) cut to a short label. No model is asked. A name the user or anything else set is never
// touched: only the default pattern is replaced, and once replaced the name no longer matches it.
export const DEFAULT_NAME = /^오케스트레이터 \d+$/;
export const NAME_MAX = 20;
export const shortName = text => {
  const flat = String(text ?? '').replace(/<\/?[a-z_]*pasted_content[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim().replace(/^[#>*\-\s"'`]+/, '');
  if (!flat || flat.startsWith('/')) return '';
  if (flat.length <= NAME_MAX) return flat;
  const cut = flat.slice(0, NAME_MAX), space = cut.lastIndexOf(' ');
  return `${(space >= 8 ? cut.slice(0, space) : cut).replace(/[\s,.:;]+$/, '')}…`;
};

export function createAutoName({ store, host }) {
  const busy = new Set();
  return {
    // The orchestrator's chat state changed.
    async touch(orchId, state) {
      const label = shortName(state?.chatTitle);
      if (!orchId || !label || busy.has(orchId)) return;
      busy.add(orchId);
      try {
        const entry = await store.get(orchId);
        if (!entry || entry.archivedAt || !DEFAULT_NAME.test(entry.title)) return;
        await store.update(orchId, { title: label });
        host.changed();
      } catch { /* a name only */ } finally { busy.delete(orchId); }
    }
  };
}
