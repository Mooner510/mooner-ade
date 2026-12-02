// The tools of the orchestration mode (docs/ORCHESTRATOR.md), as the built-in orchestrator plugin offers them over MCP. Which tools a chat gets follows
// from its role, which index.js reads from the chat's own record: an orchestrator's, a runner's, or none.
import { fault } from '../files.js';

// name -> { name, roles: ['orchestrator' | 'runner'], description, inputSchema, annotations?, run(caller, args) }
const registry = new Map();
export function defineTool(tool) { registry.set(tool.name, tool); }
export const toolsFor = role => role ? [...registry.values()].filter(tool => tool.roles.includes(role)).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations && { annotations }) })) : [];
export async function callTool(caller, name, args) {
  const tool = registry.get(name);
  if (!tool || !tool.roles.includes(caller.role)) throw fault('FORBIDDEN', 'This chat has no such tool.', 403);
  return { value: await tool.run(caller, args) };
}
