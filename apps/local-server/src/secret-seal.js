// Seals small secrets with the OS keychain through the app that started this server (Electron safeStorage in the main process, apps/desktop/src/main.js
// `secrets/seal` and `secrets/open`). Null without the app (a server started on its own: tests, verify sessions), where callers keep a 0600 file instead.
export function appSealer({ proc = process, timeoutMs = 20_000 } = {}) {
  if (!proc.connected || typeof proc.send !== 'function') return null;
  const waiting = new Map();
  let nextId = 0;
  proc.on('message', message => {
    if (message?.type !== 'secrets/result' || !waiting.has(message.id)) return;
    const done = waiting.get(message.id); waiting.delete(message.id); done(message);
  });
  const ask = (type, value) => new Promise((resolve, reject) => {
    if (!proc.connected) return reject(new Error('앱과 연결되어 있지 않습니다.'));
    const id = ++nextId;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('키체인 응답이 없습니다.')); }, timeoutMs);
    timer.unref?.();
    waiting.set(id, message => {
      clearTimeout(timer);
      if (message.ok === true && typeof message.value === 'string') resolve(message.value);
      else reject(new Error(typeof message.error === 'string' ? message.error : '키체인을 쓸 수 없습니다.'));
    });
    proc.send({ type, id, value }, error => { if (error) { clearTimeout(timer); waiting.delete(id); reject(error); } });
  });
  return { seal: text => ask('secrets/seal', text), open: sealed => ask('secrets/open', sealed) };
}
