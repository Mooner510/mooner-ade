// a local logging proxy to api.anthropic.com. Saves each /v1/messages request body to <dir>/<n>.json (local only) so two sessions' prompts can be diffed by position.
// usage: node proxy.mjs <port> <dir>
import http from 'node:http';
import https from 'node:https';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const port = Number(process.argv[2]), dir = process.argv[3]; mkdirSync(dir, { recursive: true });
let n = 0;
http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    if (req.url.startsWith('/v1/messages') && !req.url.includes('count_tokens')) { const id = String(++n).padStart(4, '0'); writeFileSync(join(dir, `${id}.json`), body); writeFileSync(join(dir, `${id}.meta`), JSON.stringify({ at: Date.now(), url: req.url, enc: req.headers['content-encoding'] ?? null })); }
    const headers = { ...req.headers, host: 'api.anthropic.com' };
    const up = https.request({ host: 'api.anthropic.com', path: req.url, method: req.method, headers }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', e => { res.statusCode = 502; res.end(String(e)); });
    up.end(body);
  });
}).listen(port, '127.0.0.1', () => console.log('proxy on', port));
