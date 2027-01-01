// The user's own PCs, brought together by their phone (docs/REMOTE_UI.md "내 PC끼리 자동 연결"): this app's half. The remote-access plugin
// (the one with the `peers` grant) hears the phone; it tells this app that the PC is on the account (`link`) and which PCs the phone vouches for (`hosts`), and asks for
// the card this app connects to other PCs with (`card`). Here the app signs in by itself through the plugin's sign-in (a PC signs in once) and takes
// the PCs into its pairings. Free of Electron: `remote` is the client of remote-link.js, `ask` gets a sign-in from the PC's other role.
//
// The person's own choices win: after 로그아웃 in "다른 PC에 접속" nothing signs in by itself until they link the PC again or press 로그인.
const LOCKED_MS = 30_000, RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000];

// `canRead()`: a quiet look at whether the sealed store opens (it must never bring up the keychain approval). `changed()`: what `card` answers may be
// different now. `adopted({ gone, rekeyed })`: a list was taken. Nothing may be new in it, but the phone names only
// PCs that know this one by now, so a link one of them turned away before is worth another try.
export function createRemoteCircle({ remote, ask, canRead = () => true, changed = () => {}, adopted = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let linked = false, account = null, pending = null, joining = null, timer = null, failures = 0, closed = false;
  const usable = () => canRead() && !remote.locked;
  const again = ms => { clearTimer(timer); if (closed) return; timer = setTimer(() => { timer = null; void settle(); }, ms); timer?.unref?.(); };
  // This app and the plugin on two accounts: neither knows the other's PCs.
  const same = () => remote.signedIn && (!account || remote.accountId === account);

  // One at a time. true when this app is signed in afterwards.
  const join = () => joining ??= (async () => {
    try { return Boolean(remote.signedIn || await remote.signInWith(ask)); } catch { return false; }
  })().finally(() => { joining = null; });

  // Whatever is still to do: read the store, sign in, take the PCs the phone brought.
  async function settle() {
    if (closed || !linked) return;
    if (!usable()) return again(LOCKED_MS);
    if (!remote.signedIn) {
      if (remote.optedOut) { pending = null; return; }
      if (!await join()) { if (failures < RETRY_MS.length) again(RETRY_MS[failures++]); return; }
      failures = 0;
      adopted({ gone: [], rekeyed: [] });
    }
    changed();
    take();
  }
  function take() {
    const list = pending;
    pending = null;
    if (!list || !same()) return;
    try { const result = remote.adoptHosts(list.hosts, list.gone); adopted(result ?? { gone: [], rekeyed: [] }); }
    catch { pending = list; again(LOCKED_MS); }
  }
  return {
    link(message) {
      linked = message.linked === true;
      account = message.account ?? null;
      failures = 0;
      if (!linked) { pending = null; clearTimer(timer); timer = null; return; }
      if (message.fresh === true && usable()) { try { remote.optIn(); } catch { /* the store is locked: settle() looks again */ } }
      void settle();
    },
    hosts(hosts, gone) {
      pending = { hosts, gone };
      if (usable() && same()) take(); else void settle();
    },
    // null while this app can not connect to other PCs by itself.
    card() { return linked && usable() && same() ? remote.card() : null; },
    // The person pressed 로그인: the plugin's sign-in, if there is one, instead of the browser.
    async signIn() { try { remote.optIn(); } catch { return false; } return join(); },
    close() { closed = true; clearTimer(timer); }
  };
}
