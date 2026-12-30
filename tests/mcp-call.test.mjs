import test from 'node:test';
import assert from 'node:assert/strict';
import { acpMcpCall, isHandoffWait, mcpResultText, shownStatus } from '../apps/local-server/src/mcp-call.js';
import { STATUS_KEYS, slimMessage } from '../apps/local-server/src/lazy-output.js';

test('an MCP answer is text in every chat, keeps its pictures and data, and a failure says why', () => {
  assert.equal(mcpResultText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb');
  assert.equal(mcpResultText({ content: [{ type: 'image', data: 'x' }] }), '{"content":[{"type":"image","data":"x"}]}');
  assert.equal(mcpResultText(null, { message: 'timed out awaiting tools/call after 300s' }), 'timed out awaiting tools/call after 300s');
  assert.equal(mcpResultText({ content: [], structuredContent: { ok: 1 } }), '{"content":[],"structuredContent":{"ok":1}}');
  assert.equal(mcpResultText(null), '완료');
});
test('Grok Build: only a wrapped MCP call takes the MCP name', () => {
  assert.deepEqual(acpMcpCall({ title: 'x', rawInput: { variant: 'MCPTool', tool_name: 'mooner_server__handoff_wait', tool_input: { name: 'a' } } }), { name: 'mcp__mooner_server__handoff_wait', input: { name: 'a' } });
  assert.equal(acpMcpCall({ title: 'mooner_server__handoff_wait', rawInput: { command: 'ls' } }), null);
});
test('a wait for the user shows as one everywhere, also on a device that saves data', () => {
  assert.equal(shownStatus({ status: 'working', handoff: true }), 'attention');
  assert.equal(shownStatus({ status: 'working', handoff: false }), 'working');
  assert.equal(shownStatus({ status: 'idle', handoff: true }), 'idle');
  assert.ok(STATUS_KEYS.includes('handoff'));
  const block = { type: 'tool_use', id: 't', name: 'mcp__mooner_server__handoff_wait', input: { name: 'deploy' } };
  assert.deepEqual(slimMessage({ blocks: [block] }, true).blocks, [block], 'the card keeps the script name in a finished turn');
  assert.equal(isHandoffWait('mcp__mooner_server__handoff_write'), false);
});
