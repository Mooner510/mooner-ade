// PKCE sign-in with a loopback return (RFC 8252). The Hub's approval page sends the browser back to
// http://127.0.0.1:<port>/enrolled?request=<enrollId>&code=<one-time code>, and only this process holds the verifier that
// turns that code into tokens, so a sign-in someone else started and talked the user into approving gets them nothing.
// The same file is in the remote plugin (mooner-ade-plugins remote/lib/loopback.js); keep the two the same.
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

const PAGE = '<!doctype html><meta charset="utf-8"><title>MoonerADE</title><body style="font:16px system-ui;margin:3em;text-align:center">'
  + '<h1>연결했습니다</h1><p>MoonerADE로 돌아가세요. 이 창은 닫아도 됩니다.</p></body>';

export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

// Listens on a random port of 127.0.0.1. Resolves null when it cannot. `received` resolves with the code once the browser comes
// back for the enrollment named by expect(), or with null on close() or after timeoutMs. Nothing from a request is echoed back.
export function listen({ timeoutMs = 10 * 60_000 } = {}) {
  let expected = null, done, got = null;
  const received = new Promise(resolve => { done = resolve; });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
    if (req.method !== 'GET' || url.pathname !== '/enrolled') { res.writeHead(404, headers).end(); return; }
    const code = url.searchParams.get('code') ?? '';
    if (!expected || url.searchParams.get('request') !== expected || !/^[\w-]{1,200}$/.test(code)) { res.writeHead(400, headers).end(); return; }
    res.writeHead(200, headers).end(PAGE);
    got = code;
    close();
  });
  const timer = setTimeout(() => close(), timeoutMs);
  timer.unref?.();
  function close() { clearTimeout(timer); server.close(); server.closeAllConnections?.(); done(got); }
  return new Promise(resolve => {
    server.once('error', () => { clearTimeout(timer); resolve(null); });
    server.listen(0, '127.0.0.1', () => resolve({
      redirect: `http://127.0.0.1:${server.address().port}/enrolled`,
      received,
      get got() { return got; },
      expect(id) { expected = String(id); },
      close
    }));
  });
}
