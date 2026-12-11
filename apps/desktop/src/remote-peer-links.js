// The links this PC keeps to the PCs paired for message only (scope `peer`, docs/AGENT_BUS.md "다른 PC의 채팅"): no window, no page, just the
// encrypted link, so the agents of both PCs can list and message each other's chats for as long as both ADEs are on. Peer pairings start by
// themselves, and so do control pairings the person turned the message link on for (`bus`, agreed by that PC: `bus/keep`). Every one of these
// links asks for the bus alone (`start` with `bus`), which the other PC takes with its remote access off too; a window is opened by the person, as before.
// Free of Electron: `remote` is the client of remote-link.js, `marker` keeps the host ids (see below), and the clock is injected.
//
// Why a marker: the pairings live in the sealed store (remote.bin), which the app reads only once something needs it, so a person who never
// used "다른 PC에 접속" is never asked for the keychain at start. A plain file holding only the ids of the peer pairings (no key, no token)
// tells this module whether anything needs starting; with none, nothing is read.
const RESTART_MS = 10 * 60_000, HEALTH_MS = 5 * 60_000;
// A link that is meant to stay up all day waits longer between tries than a window someone is looking at.
const BACKOFF = { baseMs: 5000, maxMs: 120_000 };
const HOST_ID = /^[\w-]{1,64}$/;
const BUS_SCOPES = ['control', 'peer'];
// The pairings that keep a message link: message-only ones, and control ones the person turned it on for.
export const keepsLink = host => host?.scope === 'peer' || (host?.scope === 'control' && host.bus === true);
const FULL_SCOPES = ['view', 'control'];
// What the person can do about a PC whose plugin answers a message link with its full scope (from before message links, or one that does not
// know the link a control pairing keeps): only an update there helps. Said where to do it, since the plugin is updated on that PC.
export const UPDATE_PLUGIN = '그 PC의 원격 접속 플러그인이 메시지 연결을 지원하지 않습니다. 그 PC에서 설정 → 플러그인 → 원격 접속을 최신 버전으로 업데이트하세요.';

export function createPeerLinks({ remote, marker, onPeer, onChange = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, restartMs = RESTART_MS, healthMs = HEALTH_MS, backoff = BACKOFF }) {
  const entries = new Map(); // hostId -> { hostId, name, link, state: 'connecting' | 'open' | 'ended', reason, timer }
  let health = null, closed = false;

  const ids = () => { try { const value = marker.read(); return (Array.isArray(value?.hosts) ? value.hosts : []).filter(id => typeof id === 'string' && HOST_ID.test(id)); } catch { return []; } };
  const remember = list => { try { marker.write({ hosts: list }); } catch { /* the next sync writes it again; at worst a restart starts none until the dialog is opened */ } };

  function stop(entry) {
    clearTimer(entry.timer);
    entry.timer = null;
    const { link } = entry;
    entry.link = null;
    try { link?.close(); } catch { /* closed */ }
  }
  function begin(host) {
    const entry = entries.get(host.hostId) ?? { hostId: host.hostId, name: host.name, link: null, state: 'connecting', reason: '', timer: null };
    entry.name = host.name;
    entries.set(host.hostId, entry);
    if (entry.link) return entry;
    clearTimer(entry.timer); entry.timer = null;
    entry.state = 'connecting'; entry.reason = '';
    let link;
    try {
      link = remote.link(host.hostId, {
        state: open => {
          if (entry.link !== link) return;
          // Any other scope than message-only: this link is not for that, so it ends here. Either that PC's person changed this PC's scope there
          // (a message-only pairing that now has view or control: the pairing follows and the person opens a window, as for any such PC), or its plugin
          // does not know message links and answered with its full scope.
          if (open && link.hello?.scope !== 'peer') {
            entry.link = null; entry.state = 'ended';
            try { link.close(); } catch { /* closed */ }
            const given = link.hello?.scope, paired = remote.pairedHost(host.hostId);
            if (paired?.scope === 'peer' && FULL_SCOPES.includes(given) && remote.setScope?.(host.hostId, given)) { entries.delete(host.hostId); api.sync({ force: true }); return; }
            entry.reason = UPDATE_PLUGIN; onChange(); return;
          }
          entry.state = open ? 'open' : 'connecting'; onChange();
        },
        // What the other PC's agents ask of this one: only over a link that offers the bus, with peer or control, and only `peers` and `send` (the app's
        // onPeer says which). The sender is the host id of this link, never anything the request names.
        peer: (action, input) => {
          if (entry.link !== link || !link.open || !BUS_SCOPES.includes(link.hello?.scope) || !link.hello.features?.includes('bus')) throw Object.assign(new Error('이 연결에서는 허용되지 않습니다.'), { code: 'FORBIDDEN' });
          return onPeer({ id: `h:${host.hostId}`, name: entry.name, scope: link.hello.scope }, action, input);
        },
        closed: info => {
          if (entry.link !== link) return;
          entry.link = null; entry.state = 'ended'; entry.reason = String(info?.message ?? '');
          // Giving up after a long outage is not a refusal: try again later. A PC that turned this one away (or has another key) is left alone until the person acts.
          if (info?.code === 'GAVE_UP' && !closed) entry.timer = setTimer(() => { entry.timer = null; if (!closed && current(host.hostId)) begin(host); }, restartMs);
          onChange();
        }
      }, { backoff, bus: true });
    } catch (error) { entry.state = 'ended'; entry.reason = String(error?.message ?? error); onChange(); return entry; }
    entry.link = link;
    onChange();
    return entry;
  }
  // The pairing this PC holds now (the sealed store), if it is still a message-only one.
  const current = hostId => { const host = remote.pairedHost(hostId); return keepsLink(host) ? host : null; };

  function check() {
    if (closed) return;
    // Signed out (or the Hub ended the sign-in): there is no token to connect with, so the links would only fail over and over.
    if (entries.size && !remote.signedIn) stopAll(false);
  }
  function watch() { if (!health && !closed) { health = setTimer(function tick() { health = null; check(); if (entries.size && !closed) { health = setTimer(tick, healthMs); health.unref?.(); } }, healthMs); health.unref?.(); } }

  function stopAll(forget) {
    for (const entry of entries.values()) stop(entry);
    entries.clear();
    clearTimer(health); health = null;
    if (forget) remember([]);
    onChange();
  }

  const api = {
    // Looks at the pairings and brings the links in line: one for each message-only PC, none for the rest. Reads the sealed store, so it runs
    // when something has just paired or signed in, and at start only when the marker names a PC.
    sync({ force = false } = {}) {
      if (closed) return;
      if (!force && !entries.size && !ids().length) return;
      let hosts = [];
      try { hosts = remote.signedIn ? remote.pairedHosts().filter(host => keepsLink(host) && HOST_ID.test(host.hostId)) : []; } catch { hosts = []; }
      const wanted = new Set(hosts.map(host => host.hostId));
      for (const [hostId, entry] of [...entries]) if (!wanted.has(hostId)) { stop(entry); entries.delete(hostId); }
      for (const host of hosts) begin(host);
      remember(hosts.map(host => host.hostId));
      if (entries.size) watch(); else { clearTimer(health); health = null; }
      onChange();
    },
    // The person forgot a PC or signed out.
    forget(hostId) { const entry = entries.get(hostId); if (entry) { stop(entry); entries.delete(hostId); } remember(ids().filter(id => id !== hostId)); onChange(); },
    signOut() { stopAll(true); },
    // What the agent bus may reach now: links that are up, the PC's scope from its own hello, only with the bus offered.
    open() {
      return [...entries.values()].filter(entry => entry.link?.open && BUS_SCOPES.includes(entry.link.hello?.scope) && entry.link.hello.features?.includes('bus')).map(entry => ({ id: entry.hostId, name: entry.name, scope: entry.link.hello.scope }));
    },
    call(hostId, action, input, ms) {
      const entry = entries.get(hostId);
      if (!entry?.link?.open) return Promise.reject(Object.assign(new Error('그 PC와 연결되어 있지 않습니다.'), { code: 'NOT_CONNECTED' }));
      return entry.link.call(`bus/${action}`, input, ms);
    },
    // For the dialog: how the link to a PC is doing, or null when this PC keeps none to it.
    stateOf(hostId) { const entry = entries.get(hostId); return entry ? { state: entry.state, reason: entry.reason } : null; },
    close() { closed = true; stopAll(false); }
  };
  return api;
}
