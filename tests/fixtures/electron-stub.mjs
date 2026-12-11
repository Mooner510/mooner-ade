// Stand-in for the `electron` module, so tests can load apps/desktop/src/updater.js outside Electron (see electron-hooks.mjs).
// A test sets globalThis.__adeElectron before importing the updater:
//   { version, appPath, userData, onMessage(options) -> response index, messages: [], errors: [], quits: 0 }
const state = () => globalThis.__adeElectron;

export const app = {
  getName: () => 'MoonerADE',
  getVersion: () => state().version,
  getAppPath: () => state().appPath,
  getPath: name => { if (name !== 'userData' || !state().userData) throw new Error(`no ${name} path in this test`); return state().userData; },
  quit: () => { state().quits++; },
};

export const dialog = {
  // (window, options) or (options): the last argument is the options either way.
  async showMessageBox(...args) {
    const options = args.at(-1), current = state();
    current.messages.push(options);
    return { response: current.onMessage(options), checkboxChecked: false };
  },
  showErrorBox(title, content) { state().errors.push({ title, content }); },
};

// Desktop notices: recorded in notifications (when a test set the list), never shown.
export class Notification {
  static isSupported() { return true; }
  constructor(options) { this.options = options; }
  show() { state().notifications?.push(this.options); }
}

export default { app, dialog, Notification };
