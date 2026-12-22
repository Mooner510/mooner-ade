// What a plugin's panel asked to keep (`ade.setState`, API v7, plugin-page-frame.js): one JSON value per plugin, panel and project. The panel gets it back
// when its frame loads again: moved to another split, the window reloaded, the app started again. One file, the least recently written entries dropped first.
import { fault } from './files.js';

export const MAX_STATE = 64 * 1024, MAX_ENTRIES = 300;

export function createPanelState({ read, write }) {
  let entries; // key -> { value, at }, oldest write first
  let queue = Promise.resolve();
  const keyOf = (plugin, panel, project) => JSON.stringify([plugin, panel, project]);
  async function load() {
    const saved = entries ? null : await read().catch(() => null);
    return entries ??= new Map(saved && typeof saved.entries === 'object' && !Array.isArray(saved.entries) ? Object.entries(saved.entries ?? {}) : []);
  }
  return {
    get: async (plugin, panel, project) => (await load()).get(keyOf(plugin, panel, project))?.value ?? null,
    set(plugin, panel, project, value) {
      const text = JSON.stringify(value ?? null);
      if (Buffer.byteLength(text) > MAX_STATE) throw fault('PAYLOAD_TOO_LARGE', '패널이 보관할 상태가 너무 큽니다(64 KiB 이하).', 413);
      const run = queue.then(async () => {
        const all = await load(), key = keyOf(plugin, panel, project);
        all.delete(key);
        if (text !== 'null') all.set(key, { value: JSON.parse(text), at: Date.now() });
        while (all.size > MAX_ENTRIES) all.delete(all.keys().next().value);
        await write({ version: 1, entries: Object.fromEntries(all) });
      });
      queue = run.catch(() => {});
      return run;
    }
  };
}
