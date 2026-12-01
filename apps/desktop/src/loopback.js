// PKCE sign-in with a loopback return (RFC 8252). The Hub's approval page sends the browser back to
// http://127.0.0.1:<port>/enrolled?request=<enrollId>&code=<one-time code>, and only this process holds the verifier that
// turns that code into tokens, so a sign-in someone else started and talked the user into approving gets them nothing.
// The same file is in the remote plugin (mooner-ade-plugins remote/lib/loopback.js); keep the two the same.
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

// The page the browser lands on. It looks like the Hub's device screens (internal/hub/web in mooner-ade-hub) and the app: a neutral dark (or light, following
// the OS) ground, one panel with a thin border, the logo, the one cyan. Self-contained (inline style and SVG, no script, no request goes out), so the CSP below
// can shut everything else.
const CSS = `
:root{color-scheme:dark light;--bg:#0c0d0f;--surface:#141518;--raised:#1b1d21;--border-strong:#33363c;--text:#e4e6ea;--muted:#979aa0;--accent:#5ec8e5;--ok:#3fb950;--ok-soft:rgb(63 185 80/.15)}
@media(prefers-color-scheme:light){:root{--bg:#ecedee;--surface:#fff;--raised:#f5f6f7;--border-strong:#cdd0d4;--text:#1d2127;--muted:#626870;--accent:#087a9b;--ok:#1a7f37;--ok-soft:rgb(26 127 55/.12)}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:28px 20px;background:var(--bg);color:var(--text);font:400 16px/1.6 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif;letter-spacing:-.01em;word-break:keep-all;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:26rem;display:flex;flex-direction:column;gap:22px}
.brand{display:flex;flex-direction:column;align-items:center;gap:4px;text-align:center}
.mark{width:72px;height:72px;margin-bottom:8px;overflow:visible;filter:drop-shadow(0 14px 30px color-mix(in srgb,var(--accent) 30%,transparent))}
.word{margin:0;color:var(--text);font-size:28px;font-weight:700;letter-spacing:-.02em;line-height:1.15}
.word b{font-weight:800;color:var(--accent)}
.panel{display:flex;flex-direction:column;align-items:center;gap:10px;padding:26px 20px 24px;border:1px solid var(--border-strong);border-radius:14px;text-align:center;background:linear-gradient(180deg,color-mix(in srgb,var(--accent) 7%,var(--surface)),var(--surface) 140px)}
.icon{display:grid;place-items:center;width:56px;height:56px;margin-bottom:4px;border-radius:50%;background:var(--ok-soft);color:var(--ok)}
.icon svg{width:28px;height:28px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
h1{margin:0;font-size:22px;font-weight:700;letter-spacing:-.02em}
p{margin:0;color:var(--muted);font-size:14.5px;line-height:1.55}
@media(prefers-reduced-motion:no-preference){.brand,.panel{animation:rise .32s cubic-bezier(.22,1,.36,1) both}.panel{animation-delay:60ms}@keyframes rise{from{opacity:0;transform:translateY(10px)}}}`;
const MARK = '<svg class="mark" viewBox="64 64 896 896" aria-hidden="true"><defs>'
  + '<linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#23262c"/><stop offset="1" stop-color="#0c0d0f"/></linearGradient>'
  + '<linearGradient id="b" x1=".1" y1="0" x2=".9" y2="1"><stop offset="0" stop-color="#9ae6f8"/><stop offset=".55" stop-color="#5ec8e5"/><stop offset="1" stop-color="#2fb3d6"/></linearGradient>'
  + '<mask id="c"><rect width="1024" height="1024" fill="#fff"/><circle cx="560" cy="370" r="225" fill="#000"/></mask></defs>'
  + '<rect x="64" y="64" width="896" height="896" rx="212" fill="url(#a)" stroke="#ffffff14" stroke-width="3"/>'
  + '<circle cx="415" cy="440" r="265" fill="url(#b)" mask="url(#c)"/>'
  + '<g fill="none" stroke="#e4e6ea" stroke-width="58" stroke-linecap="round" stroke-linejoin="round"><path d="M630 600 L720 670 L630 740"/><path d="M760 775 H860"/></g></svg>';
const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
  + `<meta name="color-scheme" content="dark light"><title>연결했습니다 · MoonerADE</title><style>${CSS}</style></head><body><main>`
  + `<header class="brand">${MARK}<p class="word">Mooner <b>ADE</b></p></header>`
  + '<section class="panel"><span class="icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>'
  + '<h1>연결했습니다</h1><p>MoonerADE로 돌아가세요.<br>이 창은 닫아도 됩니다.</p></section></main></body></html>';
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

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
    res.writeHead(200, { ...headers, 'content-security-policy': PAGE_CSP }).end(PAGE);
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
