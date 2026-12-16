// One MCP server over Streamable HTTP, as the scheduler reaches it (a tool step, a draft sent from an issue, the step editor's tool lists).
// A server answers a request either as JSON or as an SSE stream (`text/event-stream`, the onestore server does this), and may hand out a session
// (`Mcp-Session-Id`) that every later request of the same connection must carry.

// The JSON-RPC reply to request `id` in a response body: the body itself (JSON), or the `data:` of the SSE event that answers it
// (notifications and other events on the stream are passed over).
export function mcpReplyOf(text, contentType, id) {
  if (!/text\/event-stream/i.test(String(contentType ?? ''))) return text.trim() ? JSON.parse(text) : null;
  let found = null;
  for (const event of text.replace(/\r\n?/g, '\n').split(/\n\n+/)) {
    const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data.trim()) continue;
    let message; try { message = JSON.parse(data); } catch { continue; }
    if (message && (message.id === id || (id === undefined && ('result' in message || 'error' in message)))) { found = message; break; }
  }
  if (!found) throw Object.assign(new Error('MCP 서버의 응답에서 결과를 찾지 못했습니다.'), { code: 'TOOL_FAILED', status: 502 });
  return found;
}

// A connection: initialize (with the session it gives), then requests. `fail(message)` makes the error the caller throws.
export function mcpConnection({ url, headers, timeoutMs, fetchImpl = fetch, fail, clientName = 'ade-scheduler', clientVersion = '0' }) {
  let session = '';
  const send = async (message, { notify = false } = {}) => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers, ...(session && { 'mcp-session-id': session }) },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }), signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw fail(`거절했습니다(HTTP ${response.status}).`);
    session = response.headers.get('mcp-session-id') || session;
    const text = await response.text();
    if (notify) return null;
    let reply;
    try { reply = mcpReplyOf(text, response.headers.get('content-type'), message.id); } catch { throw fail('알아볼 수 없는 응답을 보냈습니다.'); }
    if (reply?.error) throw fail(String(reply.error.message ?? '도구 호출에 실패했습니다.'), true);
    return reply?.result;
  };
  return {
    async open() {
      await send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: clientName, version: clientVersion } } });
      await send({ method: 'notifications/initialized' }, { notify: true }).catch(() => {});
    },
    request: (method, params, id = 2) => send({ id, method, params })
  };
}
