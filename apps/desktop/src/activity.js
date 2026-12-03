// Whether the person is using this MoonerADE, for the remote-access plugin: it holds a phone's push while the PC is in use and sends it
// once the PC has been idle for the time the phone chose (`app/activity`, answered in main.js). Only two facts leave this module:
// whether a MoonerADE window has the focus, and how long ago the person last used it. Nothing about what they do.
//
// "Last used": while a window has the focus, the system's idle time (no key or mouse for that long, in any app, which is also how a
// person who walked away from a focused window turns idle); without focus, the time since the last window lost it.

export function createActivity({ now = Date.now, isFocused, idleSeconds = () => 0 }) {
  // Before the first blur is seen the app was just started: counts as used now.
  let leftAt = now();
  return {
    // A window lost the focus (app 'browser-window-blur'); when another one of ours took it, `isFocused` still says so.
    blurred() { leftAt = now(); },
    snapshot() {
      const focused = Boolean(isFocused());
      const idle = focused ? Math.max(0, Number(idleSeconds()) || 0) * 1000 : Math.max(0, now() - leftAt);
      return { focused, idleMs: Math.round(idle) };
    }
  };
}
