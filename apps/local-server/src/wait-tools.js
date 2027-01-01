// The MCP tools that wait for the user, as plugins declare them (plugin API v8 `mcp.waits`, docs/PLUGINS.md "사용자를 기다리는 도구"). While such a call runs the
// chat works, but on the user: it is marked like one with a question. What the tool is called and how its answer reads is the plugin's; nothing here knows one.
// The window keeps the same list and the same rules (web chat-model.ts waitTool, waitExpired).
const MAX = 64;
let rules = [];
const name = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value), line = value => typeof value === 'string' && value.length > 0 && value.length <= 80;

// Returns whether the list changed (the windows are told, and ask again).
export function setWaitTools(list) {
  const before = JSON.stringify(rules);
  rules = (Array.isArray(list) ? list : []).filter(rule => rule && name(rule.server) && name(rule.tool) && line(rule.label)).slice(0, MAX)
    .map(({ server, tool, by, label, done, expired }) => ({ server, tool, ...(name(by) && { by }), label, ...(line(done) && { done }), expired: Array.isArray(expired) ? expired.filter(line).slice(0, 8) : [] }));
  return JSON.stringify(rules) !== before;
}
export const waitTools = () => rules;

// Every agent's call is `mcp__<server>__<tool>` (mcp-call.js). Older records: Codex had the bare tool name, Grok Build `<server>__<tool>`.
export const waitTool = called => typeof called === 'string' ? rules.find(({ server, tool }) => called === `mcp__${server}__${tool}` || called === `${server}__${tool}` || called === tool) : undefined;
// Another tool of a server that has a wait: reading or writing what is waited for is not the agent going on with something else.
export const besideWait = called => typeof called === 'string' && rules.some(({ server }) => called.startsWith(`mcp__${server}__`) || called.startsWith(`${server}__`));
// A wait that ended without what it waited for: its time was up (the tool's own limit or the agent's), or it broke off. `done` is what the tool puts in the
// answer when it did end, well or badly, so it wins.
export const waitExpired = (rule, { content, isError }) => { const text = String(content ?? ''); return !(rule.done && text.includes(rule.done)) && (isError === true || rule.expired.some(part => text.includes(part))); };
