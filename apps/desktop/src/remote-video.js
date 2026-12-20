// Serve video ranges through the existing encrypted media actions. The browser can read
// the container metadata, start playback, and seek without assembling the file in JS.
const KiB = 1024, MiB = 1024 * KiB;
const PREFIX = '/remote-video/';
const FIELDS = new Map([
  ['chat/media', ['projectId', 'id', 'path']],
  ['project/media', ['projectId', 'path']],
  ['orch/media', ['id', 'report', 'asset']]
]);
const empty = (status, headers) => new Response(null, { status, headers });

function rangeOf(range, size) {
  if (!range) return { start: 0, end: size - 1 };
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!parts || !size || (!parts[1] && !parts[2])) return null;
  const [, from, to] = parts;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

export function createVideoProxy({ link, origin }) {
  let running = 0;
  const queue = [];
  const ready = new Map();

  async function ask(action, input, stopped) {
    if (running < 2) running++;
    else await new Promise(resolve => queue.push(resolve));
    try {
      if (stopped()) return null;
      return await link.call(action, input);
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }

  return async function videoResponse(request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(PREFIX)) return null;
    const action = url.pathname.slice(PREFIX.length), fields = FIELDS.get(action);
    if (`${url.protocol}//${url.host}` !== origin || !fields || !link.hello?.api?.includes(action)) return empty(404);
    if (request.method !== 'GET') return empty(405);
    const input = Object.fromEntries(fields.map(field => [field, url.searchParams.get(field)]));
    if (Object.values(input).some(value => !value || value.length > 4096 || value.includes('\0'))) return empty(400);
    const key = JSON.stringify([action, input]);
    // Concurrent range probes can use the same metadata request. Subsequent requests
    // check the file again, including after reconnects or when a project file changes.
    let head = ready.get(key);
    if (!head) {
      head = ask(action, { ...input, info: true }, () => false).finally(() => ready.delete(key));
      ready.set(key, head);
    }
    let info;
    try { info = await head; }
    catch (error) { return empty(error.code === 'TOO_LARGE' ? 413 : error.code === 'NOT_FOUND' ? 404 : 502); }
    const { size, type, version } = info ?? {};
    if (!Number.isSafeInteger(size) || size < 0 || size > 200 * MiB || !/^video\/[\w.+-]+$/.test(type) || typeof version !== 'string') return empty(415);
    const range = request.headers.get('range'), bounds = rangeOf(range, size);
    if (!bounds) return empty(416, { 'Content-Range': `bytes */${size}` });
    const { start, end } = bounds;
    const headers = {
      'Accept-Ranges': 'bytes', 'Content-Type': type, 'Content-Length': String(end - start + 1),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` })
    };
    let at = start, cancelled = false;
    const stopped = () => cancelled || request.signal.aborted;
    const body = new ReadableStream({
      async pull(controller) {
        if (stopped() || at > end) { controller.close(); return; }
        // Smaller initial and seek chunks reduce the time to the first bytes.
        const length = Math.min(end - at + 1, at === start ? 256 * KiB : 2 * MiB);
        const piece = await ask(action, { ...input, start: at, length }, stopped);
        if (cancelled) return;
        if (request.signal.aborted) { controller.close(); return; }
        if (piece?.version !== version || piece.start !== at || piece.end !== at + length || typeof piece.data !== 'string') throw new Error('Remote video changed');
        const bytes = Buffer.from(piece.data, 'base64');
        if (bytes.length !== length) throw new Error('Incomplete remote video range');
        at += length;
        controller.enqueue(bytes);
        if (at > end) controller.close();
      },
      cancel() { cancelled = true; }
    });
    return new Response(body, { status: range ? 206 : 200, headers });
  };
}
