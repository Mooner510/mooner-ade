import { createRequire } from 'node:module';
import { on, once } from 'node:events';
import { FRAME_LIMIT, SUBPROTOCOL } from './wire.mjs';

export const requireRuntime = createRequire(new URL('../local-server/package.json', import.meta.url));
const WebSocket = requireRuntime('ws');

export * from './wire.mjs';

function send(ws, data) {
  return new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) return reject(new Error('The Hub link closed.'));
    ws.send(data, error => error ? reject(error) : resolve());
  });
}

export async function dial(hub, path, signal) {
  signal.throwIfAborted();
  for (let token = await hub.access(), attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const url = new URL(hub.origin + path);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url, SUBPROTOCOL, {
      headers: { Authorization: `Bearer ${token}` }, maxPayload: FRAME_LIMIT,
      perMessageDeflate: false, handshakeTimeout: 12_000, followRedirects: false
    });
    ws.on('error', () => {});
    const messages = on(ws, 'message', { close: ['close'], highWaterMark: 16, lowWaterMark: 4 });
    const abort = () => ws.terminate();
    signal.addEventListener('abort', abort, { once: true });
    ws.once('close', () => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
    let status;
    ws.once('unexpected-response', (_request, response) => {
      status = response.statusCode;
      response.destroy();
      ws.terminate();
    });
    try {
      await once(ws, 'open', { signal });
    } catch {
      ws.terminate();
      await messages.return();
      signal.throwIfAborted();
      if (status === 401 && attempt === 0) { token = await hub.access(token); continue; }
      throw Object.assign(new Error(status ? `Hub relay refused the connection (HTTP ${status}).` : 'Could not open the Hub relay.'), { status });
    }
    return {
      ws, messages, send: data => send(ws, data),
      close: () => ws.close(),
      destroy: () => ws.terminate()
    };
  }
}
