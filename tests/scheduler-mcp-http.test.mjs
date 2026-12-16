import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpConnection, mcpReplyOf } from '../apps/local-server/src/scheduler/mcp-http.js';

test('an MCP reply is read from JSON or from the SSE event that answers the request', () => {
  assert.deepEqual(mcpReplyOf('{"jsonrpc":"2.0","id":2,"result":{"ok":1}}', 'application/json', 2).result, { ok: 1 });
  const stream = 'event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"댓글을 달았습니다"}]}}\r\n\r\n';
  assert.equal(mcpReplyOf(stream, 'text/event-stream; charset=utf-8', 2).result.content[0].text, '댓글을 달았습니다');
  assert.throws(() => mcpReplyOf('event: message\ndata: {"jsonrpc":"2.0","id":9,"result":{}}\n\n', 'text/event-stream', 2), /결과를 찾지 못했습니다/);
});

test('a connection initializes, keeps the session the server gave and turns its errors into the caller\'s', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const message = JSON.parse(init.body); seen.push({ method: message.method, session: init.headers['mcp-session-id'] ?? null, auth: init.headers.authorization });
    const sse = body => new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 's-1' } });
    if (message.method === 'initialize') return sse({ jsonrpc: '2.0', id: message.id, result: {} });
    if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (message.params.name === 'broken') return sse({ jsonrpc: '2.0', id: message.id, error: { message: '권한이 없습니다' } });
    return sse({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'ok' }] } });
  };
  const fail = (message, raw) => Object.assign(new Error(raw ? message : `서버가 ${message}`), { code: 'TOOL_FAILED' });
  const mcp = mcpConnection({ url: 'http://mcp.test/mcp', headers: { authorization: 'Bearer x' }, timeoutMs: 1000, fetchImpl, fail });
  await mcp.open();
  assert.equal((await mcp.request('tools/call', { name: 'jira_add_comment', arguments: {} })).content[0].text, 'ok');
  await assert.rejects(mcp.request('tools/call', { name: 'broken', arguments: {} }), /^Error: 권한이 없습니다$/);
  assert.deepEqual(seen.map(item => [item.method, item.session, item.auth]), [['initialize', null, 'Bearer x'], ['notifications/initialized', 's-1', 'Bearer x'], ['tools/call', 's-1', 'Bearer x'], ['tools/call', 's-1', 'Bearer x']]);
  const refused = mcpConnection({ url: 'http://mcp.test/mcp', headers: {}, timeoutMs: 1000, fetchImpl: async () => new Response('', { status: 401 }), fail });
  await assert.rejects(refused.open(), /서버가 거절했습니다\(HTTP 401\)/);
});
