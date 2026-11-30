// API v3 workspace = v1 plus `feedback/propose`: a plugin hands MoonerADE a piece of feedback, MoonerADE asks the person in a native dialog
// and submits it only on 제출 (plugin-core.js relayWorkspace). Everything else is v1's.
import * as v1 from '../v1/workspace.js';

export const { limits, clientMessage, event, result } = v1;
const PROPOSE = ['title', 'body', 'types'];
export function request(action, value) {
  if (action !== 'feedback/propose') return v1.request(action, value);
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(PROPOSE.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]])) : null;
}
