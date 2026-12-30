// One shape for an MCP tool call, whichever agent makes it: the name Claude gives it (`mcp__<server>__<tool>`), the tool's own arguments as the input and
// its answer as text. Everything that knows a tool by its name (the cards, the "확인 필요" mark, the phone, artifacts, the steps) then works in every chat.
const ROLES_SERVER = 'ade_roles'; // account-roles.js, which imports a server's worth of modules this file must not
export const mcpToolName = (server, tool) => `mcp__${server}__${tool}`;

// The answer of an MCP call: text parts as text, as Claude's stream gives them. An answer with pictures or structured data keeps them, as JSON. A failed call says why.
export function mcpResultText(result, error, server) {
  if (typeof error?.message === 'string') return error.message;
  const parts = result?.content, structuredContent = result?.structuredContent;
  let output = result ?? error ?? '완료';
  if (Array.isArray(parts)) output = server === ROLES_SERVER ? parts.map(part => part?.text ?? '').join('') // a role's answer is one message
    : structuredContent == null && parts.every(part => part?.type === 'text' && typeof part.text === 'string') ? parts.map(part => part.text).join('\n')
      : { content: parts, ...(structuredContent != null && { structuredContent }) };
  return typeof output === 'string' ? output : JSON.stringify(output);
}

// Grok Build names the call `<server>__<tool>` and wraps the arguments: { variant: 'MCPTool', tool_name, tool_input }.
export function acpMcpCall(item) {
  const raw = item?.rawInput;
  if (raw?.variant !== 'MCPTool') return null;
  const hit = /^(?:mcp__)?([^\s]+?)__([^\s]+)$/.exec(raw.tool_name ?? item.title ?? '');
  return hit ? { name: mcpToolName(hit[1], hit[2]), input: raw.tool_input && typeof raw.tool_input === 'object' ? raw.tool_input : {} } : null;
}

// Codex gives up on an MCP call after a few minutes, Claude and Grok Build wait for hours. A tool that waits for a person (handoff_wait: up to 6 hours)
// must not be cut in one of them only.
export const MCP_TOOL_TIMEOUT_SEC = 22_000;

// The mooner server's handoff_wait, whatever its MCP server is called. A chat recorded before Codex calls carried their server has the bare tool name (chat-model.ts isHandoffWait).
export const isHandoffWait = name => typeof name === 'string' && /^(?:[^\s]+__)?handoff_wait$/.test(name);
export const isHandoffTool = name => typeof name === 'string' && /^(?:[^\s]+__)?handoff_\w+$/.test(name);
// A wait that ended without the script having ended: its time was up (the tool's own limit or the agent's), or it broke off. The tool puts the output of a
// script that did end, well or badly, under its own heading (chat-model.ts handoffExpired).
export const handoffExpired = ({ content, isError }) => !/--- 실행 출력의 끝 ---/.test(String(content ?? '')) && (isError === true || /실행이 시작되지 않았습니다|안에 끝나지 않았습니다/.test(String(content ?? '')));
// What a chat's status means to the user: a chat that waits for them to run a server script works, but on them, like one with a question.
export const shownStatus = state => state?.status === 'working' && state.handoff === true ? 'attention' : state?.status;
