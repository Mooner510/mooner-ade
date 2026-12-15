// API v4 = v3 plus the scheduler (docs/PLUGINS.md "스케줄러", docs/SCHEDULER.md): a plugin's workspace session may list the user's workflows (still
// called Commands in this contract), run and stop them, and read their runs and logs, and it hears `sched/changed` when one of them changes
// (workspace.js). It cannot make, change or delete a workflow, a schedule, a button or an issue DB. The `scheduler` feature in init says the app offers it.
// v4 reuses v3's host as it is: retiring v3 means moving what v4 uses here first (apps/desktop/plugin-api-package.mjs drops it).
import * as v3 from '../v3/host.js';

export const { validView, validBadge, pluginTerminal, actionValues, consoleEvent, consoleRequest, onMessage, validManifest, SLASH_NAME, MAX_SLASH, MAX_PROMPT } = v3;

export function encode(message, context = {}) {
  const out = v3.encode(message, context);
  return out.type === 'init' ? { ...out, features: [...out.features, 'scheduler'] } : out;
}
