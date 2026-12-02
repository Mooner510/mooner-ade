// The one-time Keychain approval of a Mac whose keychain item was made by an earlier build (see secure-storage.js).
// Kept free of Electron so it can be tested: the dialogs and the repair process are injected.
//
// Reading the key never shows a Keychain window, so a Mac that has not approved the helper yet cannot open its saved sign-in
// and the app used to stop there. This asks the user once, runs the repair in a process of its own (the helper's own window is
// the macOS "Always Allow" one) and then lets the app read again. The helper keeps its identity across updates, so after
// "Always Allow" no later version asks again.
export function createKeychainApproval({ offer, repair, finished, retry, now = Date.now, spacing = 60_000 }) {
  let busy = false, last = -Infinity;
  // Returns whether an offer was started. At most one is open at a time, and a "나중에" is not asked again for `spacing` ms.
  return function request() {
    if (busy || now() - last < spacing) return false;
    busy = true;
    void (async () => {
      try {
        if (!await offer()) return;
        let ok = false;
        try { ok = await repair() === true; } catch { /* reported below */ }
        if (ok) retry();
        await finished(ok);
      } catch { /* a dialog that cannot be shown must not break the app */ }
      finally { last = now(); busy = false; }
    })();
    return true;
  };
}
