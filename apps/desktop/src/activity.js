// Whether the person is using this MoonerADE, for the remote-access plugin: it holds a phone's push while the PC is in use and sends it
// once the PC has been idle for the time the phone chose (`app/activity`, answered in main.js). Only two facts leave this module:
// whether a MoonerADE window has the focus, and how long ago the person last used it. Nothing about what they do.
//
// "Seen": the page tells when the person looked at a terminal or a chat that had finished or asked something (`seen(id)`), so the plugin can
// drop a push about it. Only the ids and the times stay here, for SEEN_KEEP_MS (as long as the plugin may hold a push) and at most SEEN_MAX.
//
// "Last used": while a window has the focus, the system's idle time (no key or mouse for that long, in any app, which is also how a
// person who walked away from a focused window turns idle); without focus, the time since the last window lost it.

export const SEEN_KEEP_MS = 4 * 60 * 60_000;
export const SEEN_MAX = 500;

export function createActivity({ now = Date.now, isFocused, idleSeconds = () => 0 }) {
  // Before the first blur is seen the app was just started: counts as used now.
  let leftAt = now();
  const seen = new Map();
  const forget = () => {
    const limit = now() - SEEN_KEEP_MS;
    for (const [id, at] of seen) if (at < limit || seen.size > SEEN_MAX) seen.delete(id); // a Map keeps its insertion order: the oldest go first
  };
  return {
    // The person looked at this terminal or chat now. Re-adding moves it to the newest place.
    seen(id) {
      if (typeof id !== 'string' || !id || id.length > 128) return;
      seen.delete(id);
      seen.set(id, now());
      forget();
    },
    // A window lost the focus (app 'browser-window-blur'); when another one of ours took it, `isFocused` still says so.
    blurred() { leftAt = now(); },
    snapshot() {
      const focused = Boolean(isFocused());
      const idle = focused ? Math.max(0, Number(idleSeconds()) || 0) * 1000 : Math.max(0, now() - leftAt);
      forget();
      return { focused, idleMs: Math.round(idle), seen: Object.fromEntries(seen) };
    }
  };
}
