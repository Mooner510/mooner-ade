// A running app inside a report (docs/ORCHESTRATOR.md, "보고서"): a runner started the project's app on this computer and the user looks at it
// live, in the report. The window's own policy only frames ADE itself (frame-src 'self'), so the app is shown through one page of ADE's that
// frames exactly that app and nothing else:
//   window  ->  /orch-app-frame.html?url=...  (this page: ADE's origin, no script)  ->  the app (another port: another origin)
// The address is checked here, on the server: http, this computer only, and never ADE's own ports (the app would be ADE with the user's session).
// The inner frame is `credentialless`: the browser gives it a fresh, empty context, so ADE's session cookie (cookies ignore the port) never
// reaches the app's server, while the app's own storage still works for as long as it is shown. A window whose browser has no such frame shows
// a link instead (AppFrame.tsx). The sandbox keeps the app from navigating the window or opening others.
import { fault } from '../files.js';

const HOSTS = new Set(['127.0.0.1', 'localhost']); // an IPv6 literal cannot be named in a frame-src, so [::1] is not offered
const escapeHtml = text => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

// The address as it will be framed, or a refusal. `reserved`: ports that are ADE's (its server, its plugins' servers).
export function appUrl(value, reserved = []) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) throw fault('INVALID_INPUT', 'An app block needs "url": the address of the running app, like http://localhost:5173/.');
  let url;
  try { url = new URL(value.trim()); } catch { throw fault('INVALID_INPUT', `"${value.slice(0, 80)}" is not an address. Use the form http://localhost:PORT/path.`); }
  if (url.protocol !== 'http:' || !HOSTS.has(url.hostname) || url.username || url.password) throw fault('INVALID_INPUT', 'An app block shows an app that runs on this computer: http://localhost:PORT/... or http://127.0.0.1:PORT/... only. For anything else put a screenshot or a link in the report.');
  const port = Number(url.port || 80);
  if (reserved.includes(port)) throw fault('FORBIDDEN', 'That address is ADE itself, not an app of the project.', 403);
  return url.href;
}

export const appFrameCsp = url => `default-src 'none'; frame-src ${new URL(url).origin}; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`;
export const appFrameHtml = url => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>앱 화면</title>
<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;width:100%;height:100%;border:0}</style></head>
<body><iframe credentialless sandbox="allow-scripts allow-same-origin allow-forms allow-modals" referrerpolicy="no-referrer" title="앱 화면" src="${escapeHtml(url)}"></iframe></body></html>`;
