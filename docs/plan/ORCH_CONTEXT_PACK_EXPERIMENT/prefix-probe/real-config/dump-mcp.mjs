// read-only: initialize + tools/list of this chat's own ADE MCP servers -> names/descriptions/schemas/instructions (no headers saved)
import fs from 'node:fs';
const [,, mcpFile, out] = process.argv;
const cfg = JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers;
const result = {};
const parse = async res => { const ct = res.headers.get('content-type') || ''; const text = await res.text(); if (ct.includes('event-stream')) { const line = text.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).filter(Boolean).pop(); return line ? JSON.parse(line) : null; } return text ? JSON.parse(text) : null; };
for (const [name, s] of Object.entries(cfg)) {
  const headers = { ...s.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  try {
    let res = await fetch(s.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '0' } } }) });
    const init = await parse(res); const sid = res.headers.get('mcp-session-id'); if (sid) headers['mcp-session-id'] = sid;
    await fetch(s.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }).then(r => r.text());
    res = await fetch(s.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) });
    const list = await parse(res);
    result[name] = { instructions: init?.result?.instructions ?? null, serverInfo: init?.result?.serverInfo ?? null, tools: list?.result?.tools ?? [] };
    console.log(name, 'tools', result[name].tools.length, 'instructions chars', (result[name].instructions || '').length);
  } catch (e) { console.log(name, 'ERR', e.message); }
}
fs.writeFileSync(out, JSON.stringify(result));
