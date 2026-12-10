// What a working runner is doing right now, in one short line for the board (runners.js brief `liveLine`). `lastLine` is its last finished answer and
// shows only once a turn ends; the user wants to see during the turn that the runner is alive. Tool input can hold secrets: only one short field is kept.
export const LIVE = { max: 120, gapMs: 1500, tail: 600 };

const one = (value, max = LIVE.max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
// What looks like a secret is masked before the line is kept (this line also goes out to remote windows with the board): a bearer token or a JWT, a known key
// format (AWS, GitHub, Slack, Google, sk-), a value named like a secret (also JSON and headers), a password on a command line, credentials inside a URL,
// and a long opaque string.
export const masked = text => String(text ?? '')
  .replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 ***')
  .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}(?:\.[\w-]*)?/g, '***')
  .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{20,}|\bsk-[A-Za-z0-9_-]{16,}|\bxox[baprs]-[\w-]{10,}|\bAIza[\w-]{30,}/g, '***')
  // https://user:pw@host: the credentials of a URL
  .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
  // headers that carry a credential
  .replace(/\b(cookie|set-cookie|authorization|proxy-authorization|x-[\w-]*(?:key|token|secret)[\w-]*)(["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\n"']*)/gi, '$1$2***')
  // flags that take a password or user:password
  .replace(/(\s(?:-u|--user|--proxy-user)\s+)("[^"]*"|'[^']*'|\S+)/g, '$1***')
  .replace(/(\bsshpass\s+-p\s*)("[^"]*"|'[^']*'|\S+)/g, '$1***')
  .replace(/(\bmysql(?:dump|admin)?\b[^|;&\n]*?\s-p)\S+/gi, '$1***')
  .replace(/(--?[\w-]*(?:key|token|secret|password|passwd)[\w-]*)(=|\s+)("[^"]*"|'[^']*'|\S+)/gi, '$1$2***')
  // name = value, also `"api_key": "value"` (a quote between the name and the colon)
  .replace(/\b(\w*(?:key|token|secret|password|passwd)\w*)(["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&,}]+)/gi, '$1$2***')
  // `password hunter2`: only a value with a digit or a symbol in it, so prose like "password reset" stays readable
  .replace(/\b(password|passwd|secret|token)(\s+)(?=\S*[\d!@#$%^&*])\S+/gi, '$1$2***')
  .replace(/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}\b/g, '***')
  .replace(/\b(?=[A-Za-z]*[a-z])(?=[A-Za-z]*[A-Z])[A-Za-z]{40,}\b/g, '***');
const field = (input, ...names) => { for (const name of names) if (typeof input?.[name] === 'string' && input[name].trim()) return input[name]; return ''; };
const shortPath = (file, root) => {
  const norm = value => String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, ''), full = norm(file), base = norm(root);
  if (base && full.startsWith(`${base}/`)) return full.slice(base.length + 1);
  return full.split('/').filter(Boolean).slice(-2).join('/');
};

// One tool call as "Name what": the tool and the one field that says what it does.
export function toolLine(name, input, root = '') {
  const tool = typeof name === 'string' ? name : '', mcp = /^mcp__(.+?)__(.+)$/.exec(tool), args = input && typeof input === 'object' ? input : {};
  let what;
  switch (tool) {
    case 'Bash': case 'PowerShell': case 'Monitor': what = field(args, 'description', 'command'); break;
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': what = shortPath(field(args, 'file_path', 'notebook_path', 'path'), root); break;
    case 'Glob': case 'Grep': what = field(args, 'pattern'); break;
    // A query string can carry a token.
    case 'WebFetch': what = field(args, 'url').split(/[?#]/)[0]; break;
    case 'Task': case 'Agent': what = field(args, 'description'); break;
    case 'Patch': { const list = Array.isArray(args.changes) ? args.changes : Array.isArray(args.locations) ? args.locations : []; what = field(args, 'description') || list.map(item => shortPath(item?.path, root)).filter(Boolean).slice(0, 3).join(', '); break; }
    case 'TodoWrite': what = ''; break;
    default: what = field(args, 'description', 'query', 'path', 'pattern', 'title');
  }
  return one(masked(`${mcp ? `${mcp[1]}: ${mcp[2]}` : tool} ${what}`));
}
// The line being written: its last line with words in it, without markdown marks.
export function textLine(text) {
  const last = String(text ?? '').split('\n').map(line => line.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '').replace(/\*\*|`/g, '').trim()).filter(Boolean).at(-1);
  return last ? one(masked(last)) : '';
}

// The line of each runner chat while its turn runs. `changed` is called at most once a `gapMs` and only after a line changed (the board's reads are
// bounded already, but every `orch/changed` asks every window for the state and the board again).
export function createLiveLines({ changed, gapMs = LIVE.gapMs, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const lines = new Map(); // chat key -> { line, text }
  let timer = null;
  const set = (key, line) => {
    const held = lines.get(key) ?? { line: '', text: '' };
    lines.set(key, held);
    if (!line || held.line === line) return;
    held.line = line;
    if (timer) return;
    timer = setTimer(() => { timer = null; changed(); }, gapMs);
    timer?.unref?.();
  };
  return {
    // Every event of a runner's chat; `root()` is where it works (paths are shown from there), asked only for a tool call.
    take(key, event, root = () => '') {
      if (event?.kind === 'result') { lines.delete(key); return; }
      if (event?.kind === 'delta') {
        const main = !event.parentToolUseId;
        if (event.phase === 'start' && main) { const held = lines.get(key); if (held) held.text = ''; return; }
        if (event.phase === 'text' && main && typeof event.text === 'string') {
          const held = lines.get(key) ?? { line: '', text: '' };
          held.text = `${held.text}${event.text}`.slice(-LIVE.tail);
          lines.set(key, held);
          set(key, textLine(held.text));
          return;
        }
        if (event.phase === 'tool' && typeof event.name === 'string') set(key, toolLine(event.name, event.input, root()));
        return;
      }
      if (event?.kind === 'message' && event.role === 'assistant') {
        const blocks = Array.isArray(event.blocks) ? event.blocks : [], tool = blocks.findLast(block => block?.type === 'tool_use');
        if (tool) { set(key, toolLine(tool.name, tool.input, root())); return; }
        if (!event.parentToolUseId) { const text = blocks.filter(block => block?.type === 'text').map(block => block.text).join('\n'); if (text.trim()) set(key, textLine(text)); }
        return;
      }
      if (event?.kind === 'task' && event.phase === 'progress' && typeof event.activity === 'string' && event.activity.trim()) set(key, one(masked(event.activity)));
    },
    line: key => lines.get(key)?.line || '',
    forget: key => { lines.delete(key); },
    stop: () => { if (timer) { clearTimer(timer); timer = null; } }
  };
}
