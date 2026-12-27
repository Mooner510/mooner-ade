// Loaded into the two MoonerADEs of t-my-pcs.mjs and everything they start (NODE_OPTIONS --require, and electron -r): a computer name of its own, and in Electron's main
// process an answer to every native dialog (the approving button, written to MY_PCS_DIALOGS), no page in the user's browser, and no window that takes the
// focus from whatever the user is doing. Test only: nothing in the product loads it.
const os = require('node:os');
if (process.env.MY_PCS_NAME) { os.hostname = () => process.env.MY_PCS_NAME; require('node:module').syncBuiltinESMExports(); }
let electron = null;
// NODE_OPTIONS loads this before Electron's own modules exist; `electron -r` loads it again once they do.
if (process.versions.electron && process.type === 'browser') try { electron = require('electron'); } catch { delete require.cache[__filename]; }
if (electron) {
  const { app, dialog, shell, BrowserWindow } = electron;
  const answer = options => {
    const buttons = options.buttons ?? [], response = buttons[0] === '취소' ? options.cancelId ?? 0 : 0;
    require('node:fs').appendFileSync(process.env.MY_PCS_DIALOGS, JSON.stringify({ message: options.message, detail: options.detail, button: buttons[response] }) + '\n');
    return { response, checkboxChecked: false };
  };
  dialog.showMessageBox = async (...args) => answer(args.at(-1));
  shell.openExternal = async () => {};
  app.focus = () => {};
  BrowserWindow.prototype.focus = () => {};
  BrowserWindow.prototype.show = function show() { this.showInactive(); };
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
}
