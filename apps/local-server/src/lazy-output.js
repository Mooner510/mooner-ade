// What a remote device (the phone, another PC's window) gets of a chat's tool output: the text of a finished tool run or a `!` command is
// left out of the event and fetched when the card is opened (`chat/tool-output`: the head first, then all of it). A session opts in when
// the plugin opens it with `lazyOutput` (docs/REMOTE_UI.md); every other client gets the events whole.
//
// Only output the card draws as plain text is held back, and only what is longer than the first step shows (a short result costs less than the
// round trip to fetch it, and a card that parses it, like a background job's start line, still gets it). Errors stay whole (the card reads them for a refusal or an auto-mode block), as
// do the tools whose result the page parses (plan, questions, web search, agents, MCP): those are not in TEXT_TOOLS.
export const HEAD = 1000;      // what the first step of a card shows
export const MAX_REPLY = 1_000_000; // the most one reply carries, so a huge file does not fill the link
const TEXT_TOOLS = new Set(['Bash', 'PowerShell', 'BashOutput', 'Read', 'Grep', 'Glob', 'LS', 'WebFetch']);
const KEEP_NAMES = 4000;
// Same count the cards show: lines of the text without its trailing newlines.
const linesOf = text => { const body = text.replace(/\n+$/, ''); return body ? body.split('\n').length : 0; };

// The first `limit` characters, not cutting a surrogate pair in half.
export function head(text, limit) {
  if (!(limit < text.length)) return text;
  const end = /[\ud800-\udbff]/.test(text[limit - 1] ?? '') ? limit - 1 : limit;
  return text.slice(0, end);
}

// One per remote session. `names`: tool call id → tool name (a result carries only the id); `watched`: `!` runs whose live output this session asked for.
export function createLazyOutput() {
  const names = new Map(), watched = new Set();
  const learn = (id, name) => {
    if (typeof id !== 'string' || typeof name !== 'string') return;
    names.delete(id); names.set(id, name);
    if (names.size > KEEP_NAMES) names.delete(names.keys().next().value);
  };
  // The event as this session gets it, or null when it gets none.
  function slim(event) {
    if (!event || typeof event !== 'object') return event;
    if (event.kind === 'message') { for (const block of Array.isArray(event.blocks) ? event.blocks : []) if (block?.type === 'tool_use') learn(block.id, block.name); }
    else if (event.kind === 'delta' && event.phase === 'tool') learn(event.id, event.name);
    if (event.kind === 'tool_result' && !event.isError && typeof event.content === 'string' && event.content.length > HEAD && TEXT_TOOLS.has(names.get(event.toolUseId))) {
      return { ...event, content: '', lazy: { size: event.content.length, lines: linesOf(event.content) } };
    }
    if (event.kind === 'shell') {
      if (event.phase === 'output') return watched.has(event.id) ? event : null;
      if (event.phase === 'end') {
        // A run watched to its end already has all of it on screen.
        if (watched.delete(event.id)) return event;
        const stdout = String(event.stdout ?? ''), stderr = String(event.stderr ?? '');
        if (stdout.length + stderr.length > HEAD) return { ...event, stdout: '', stderr: '', lazy: { stdout: stdout.length, stderr: stderr.length, stdoutLines: linesOf(stdout), stderrLines: linesOf(stderr) } };
      }
    }
    return event;
  }
  return {
    // A socket message ({type:'chat/event', id, event}) or any other: the message to send, or null.
    message(value) {
      if (value?.type !== 'chat/event') return value;
      const event = slim(value.event);
      return event ? (event === value.event ? value : { ...value, event }) : null;
    },
    // The stored events of `chat/open`.
    events: list => list.map(slim).filter(Boolean),
    watch(id, on) { if (typeof id === 'string') { if (on) watched.add(id); else watched.delete(id); } }
  };
}
