// The orchestrator plugin carries tool calls and nothing else (docs/ORCHESTRATOR.md): which tools a chat has and what a call does are decided by the
// local server (local-server/src/orchestration/tools.js), from the calling chat's own record. The two ways an agent reaches it share this file:
// mcp.mjs (a stdio server a terminal can run, which asks the host over loopback) and the host itself (an HTTP MCP endpoint, so a chat needs no
// process of its own).
export const VERSION = '0.2.0';
export const NAME = 'orchestrator';
// How long one call may take. A tool never waits for a person or for a runner's turn: it starts the thing and returns.
export const CALL_TIMEOUT_MS = 60_000;

// What an agent reads as the tool's result: the server's value as JSON text.
export const toolResult = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null) }] });
