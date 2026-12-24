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

// The player asks for the same bytes many times: a seek makes Chromium end and start a range request every 256 KiB or so, and each one it leaves had
// more on its way. So a video is read in blocks that every request shares, on their way or kept: nothing goes over the link twice.
// What a player waits for is mostly the link's round trip (this PC, the Hub, the other PC and back), so blocks are asked for ahead of it, several at
// once. The window doubles only while the player keeps reading: a video that is only looked at (preload) costs little.
const BLOCK = 256 * KiB, AHEAD = 12, FETCHES = 12;   // 3 MiB on its way at most, under the 8 MiB send buffer of the other PC's plugin
const KEPT = 48 * MiB, VIDEOS = 32;                   // per window
const FRESH = 30_000;                                 // for this long a video's version is taken as known without asking the PC again
const TRIES = 6;                                      // a block whose link dropped is asked for again on the next one: the player only waits
const LOST = new Set(['REMOTE_DISCONNECTED', 'REMOTE_TIMEOUT']);
// On a slow line much on its way only makes a seek wait behind it: about this many ms of what the line carries.
const AHEAD_MS = 1500, SAMPLE = 128 * KiB;
const changed = () => Object.assign(new Error('Remote video changed'), { code: 'CHANGED' });

export function createVideoProxy({ link, origin, now = Date.now }) {
  let running = 0, keptBytes = 0;
  // What the line carries, in bytes per ms, measured while anything is asked for (0: not known yet).
  let rate = 0, since = 0, came = 0;
  function arrived(bytes) {
    came += bytes;
    const took = Date.now() - since;
    if (came < SAMPLE || took < 50) return;
    rate = rate ? (rate + came / took) / 2 : came / took;
    since = Date.now(); came = 0;
  }
  const most = () => rate ? Math.max(1, Math.min(AHEAD, Math.ceil(rate * AHEAD_MS / BLOCK))) : AHEAD;
  const queue = [], videos = new Map(), kept = new Map();   // kept: block -> { video, index }, least recently used first

  async function ask(action, input, wanted = () => true) {
    if (running < FETCHES) { if (!running++) { since = Date.now(); came = 0; } }
    else await new Promise(resolve => queue.push(resolve));
    try {
      for (let tries = 1; ; tries++) {
        if (!wanted()) throw new Error('Remote video no longer wanted');
        try {
          const piece = await link.callRaw(action, input);   // waits for the link to be up
          arrived(typeof piece?.data === 'string' ? piece.data.length * 3 / 4 : piece?.data?.length ?? 0);
          return piece;
        } catch (error) { if (!LOST.has(error.code) || tries >= TRIES) throw error; since = Date.now(); came = 0; }
      }
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }

  function drop(block) {
    const held = kept.get(block);
    if (!held) return;
    kept.delete(block); keptBytes -= block.size;
    if (held.video.blocks.get(held.index) === block) held.video.blocks.delete(held.index);
  }
  function forget(video) { for (const block of [...video.blocks.values()]) drop(block); video.blocks.clear(); video.meta = null; }
  function videoOf(key, action, input) {
    const video = videos.get(key) ?? { action, input, meta: null, checked: 0, blocks: new Map(), asking: null };
    videos.delete(key); videos.set(key, video);
    for (const [old, item] of videos) { if (videos.size <= VIDEOS) break; videos.delete(old); forget(item); }
    return video;
  }
  // What the PC says the file is now. A different version than what is held: what is held goes.
  function learn(video, { size, type, version } = {}) {
    if (!Number.isSafeInteger(size) || typeof version !== 'string') throw new Error('Invalid remote video');
    const other = video.meta && video.meta.version !== version;
    if (other) forget(video);
    video.meta = { size, type, version }; video.checked = now();
    if (other) throw changed();
  }
  // The sizes alone: for a range from the end, one past it, or a video last asked about a while ago. Requests at the same time share it.
  function askInfo(video) {
    video.asking ??= ask(video.action, { ...video.input, info: true }).then(info => learn(video, info)).finally(() => { video.asking = null; });
    return video.asking;
  }
  // `reader`: { stopped() }. A block that waits for its turn is not asked for any more once every reader of it stopped; one on its way is kept.
  function blockOf(video, index, reader) {
    let block = video.blocks.get(index);
    if (!block) {
      block = { size: 0, readers: new Set([reader]), loaded: null };
      video.blocks.set(index, block);
      const start = index * BLOCK;
      block.loaded = ask(video.action, { ...video.input, start, length: BLOCK }, () => [...block.readers].some(item => !item.stopped())).then(piece => {
        learn(video, piece);
        const { data } = piece, bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : data;
        if (!Buffer.isBuffer(bytes) || piece.start !== start || bytes.length !== Math.min(BLOCK, piece.size - start)) throw new Error('Incomplete remote video range');
        if (video.blocks.get(index) === block) {
          block.size = bytes.length; keptBytes += block.size; kept.set(block, { video, index });
          for (const [old] of kept) { if (keptBytes <= KEPT) break; drop(old); }
        }
        block.readers.clear();
        return { bytes, version: piece.version };
      });
      block.loaded.catch(() => { if (video.blocks.get(index) === block) video.blocks.delete(index); });   // also: nobody may be waiting for it any more
    }
    if (block.size) { const held = kept.get(block); kept.delete(block); kept.set(block, held); } else block.readers.add(reader);
    return block.loaded;
  }

  return async function videoResponse(request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(PREFIX)) return null;
    const action = url.pathname.slice(PREFIX.length), fields = FIELDS.get(action);
    if (`${url.protocol}//${url.host}` !== origin || !fields || !link.hello?.api?.includes(action)) return empty(404);
    if (request.method !== 'GET') return empty(405);
    const input = Object.fromEntries(fields.map(field => [field, url.searchParams.get(field)]));
    if (Object.values(input).some(value => !value || value.length > 4096 || value.includes('\0'))) return empty(400);
    const range = request.headers.get('range'), from = Number(/^bytes=(\d+)-/i.exec(range ?? 'bytes=0-')?.[1] ?? NaN);
    const video = videoOf(JSON.stringify([action, input, url.searchParams.get('v')]), action, input);
    let cancelled = false;
    const reader = { stopped: () => cancelled || request.signal.aborted };
    // A block says the size, the type and the version too: a range with a known start needs no request of its own for them.
    const identify = async () => {
      if (video.meta && now() - video.checked < FRESH) return;
      if (video.meta || !Number.isSafeInteger(from)) return askInfo(video);
      try { await blockOf(video, Math.floor(from / BLOCK), reader); }
      catch (error) { if (error.code !== 'INVALID_INPUT') throw error; await askInfo(video); }   // past the end: 416 below
    };
    try {
      // The file changed since it was held: what was held is gone by now, so the second look starts from the new file.
      await identify().catch(error => { if (error.code !== 'CHANGED') throw error; return identify(); });
    } catch (error) { return empty(error.code === 'TOO_LARGE' ? 413 : error.code === 'NOT_FOUND' ? 404 : 502); }
    const { size, type, version } = video.meta ?? {};
    if (!Number.isSafeInteger(size) || size < 0 || size > 200 * MiB || !/^video\/[\w.+-]+$/.test(type)) return empty(415);
    const bounds = rangeOf(range, size);
    if (!bounds) return empty(416, { 'Content-Range': `bytes */${size}` });
    const { start, end } = bounds;
    const headers = {
      'Accept-Ranges': 'bytes', 'Content-Type': type, 'Content-Length': String(end - start + 1),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` })
    };
    const ahead = [], last = Math.floor(end / BLOCK);   // the blocks this request waits for, in order
    let next = Math.floor(start / BLOCK), at = start, depth = 1;
    const body = new ReadableStream({
      async pull(controller) {
        if (reader.stopped() || at > end) { controller.close(); return; }
        while (ahead.length < depth && next <= last) ahead.push(blockOf(video, next++, reader));
        const block = await ahead.shift();
        if (cancelled) return;
        if (request.signal.aborted) { controller.close(); return; }
        if (block.version !== version) throw changed();
        const offset = at % BLOCK, bytes = block.bytes.subarray(offset, Math.min(block.bytes.length, offset + end - at + 1));
        at += bytes.length;
        depth = Math.min(most(), depth * 2);
        controller.enqueue(new Uint8Array(bytes));   // a copy: the stream may hand its buffer over, and the block is shared
        if (at > end) controller.close();
      },
      cancel() { cancelled = true; }
    });
    return new Response(body, { status: range ? 206 : 200, headers });
  };
}
