import test from 'node:test';
import assert from 'node:assert/strict';
import { acpMcpCall, mcpResultText, shownStatus } from '../apps/local-server/src/mcp-call.js';
import { STATUS_KEYS, slimMessage } from '../apps/local-server/src/lazy-output.js';
import { besideWait, setWaitTools, waitExpired, waitTool } from '../apps/local-server/src/wait-tools.js';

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
test('a wait for the user shows as one everywhere, also on a device that saves data', t => {
  assert.equal(shownStatus({ status: 'working', handoff: true }), 'attention');
  assert.equal(shownStatus({ status: 'working', handoff: false }), 'working');
  assert.equal(shownStatus({ status: 'idle', handoff: true }), 'idle');
  assert.ok(STATUS_KEYS.includes('handoff'));
  const block = { type: 'tool_use', id: 't', name: 'mcp__mooner_server__handoff_wait', input: { name: 'deploy' } };
  const declared = { server: 'mooner_server', tool: 'handoff_wait', by: 'name', label: '실행을 기다리는 중', done: '--- 실행 출력의 끝 ---', expired: ['실행이 시작되지 않았습니다'] };
  assert.notDeepEqual(slimMessage({ blocks: [block] }, true).blocks, [block], 'no tool is known by its name');
  assert.equal(setWaitTools([declared, { server: 'x y', tool: 'a', label: 'b' }, null]), true); t.after(() => setWaitTools([]));
  assert.equal(setWaitTools([declared]), false, 'the same list: nobody is told');
  assert.deepEqual(slimMessage({ blocks: [block] }, true).blocks, [block], 'the card keeps the script name in a finished turn');
  assert.deepEqual([waitTool('mcp__mooner_server__handoff_write'), besideWait('mcp__mooner_server__handoff_write'), besideWait('Bash')], [undefined, true, false]);
  const ended = (content, isError = false) => waitExpired(waitTool('handoff_wait'), { content, isError });
  assert.deepEqual([ended('x 실행이 시작되지 않았습니다.'), ended('timed out', true), ended('실패\n--- 실행 출력의 끝 ---', true), ended('ok')], [true, true, false, false]);
});
