// One Node process for every built-in plugin (ade-control, agent-bus, orchestrator, scheduler), instead of one each: they are small and always on, and a
// Node process costs about 50 MB however little it does. The app (src/builtin-host.js) loads each plugin's host.mjs here as a module and talks
// to it in envelopes: `{ op: 'load', key, main }` starts one, `{ to: key, message }` is a message for it, and it answers `{ from: key, message }`
// or `{ from: key, exit: code }` when it stops. `key` is new for every start, so a plugin turned off and on again gets a fresh module instance.
import { pathToFileURL } from 'node:url';

const SHARED = Symbol.for('ade.builtinHost');
const channels = new Map();
let loading = null, queue = Promise.resolve();

const toApp = envelope => { if (process.connected) process.send(envelope); };
function makeChannel(key) {
  const handlers = [], early = [];
  const channel = {
    key, open: true, ready: false,
    send: message => { if (channel.open) toApp({ from: key, message }); },
    onMessage: handler => { handlers.push(handler); },
    // A plugin "exits" by closing its channel: its listeners were closed by its own shutdown, and the process stays for the others.
    exit: code => {
      if (!channel.open) return;
      channel.open = false; channels.delete(key);
      toApp({ from: key, exit: Number.isInteger(code) ? code : 0 });
    },
    deliver: message => {
      if (!channel.open) return;
      // The app sends `init` right after `load`; until the module has run its top level, messages wait here.
      if (!channel.ready) { early.push(message); return; }
      for (const handler of handlers) {
        try { handler(message); }
        catch (error) { channel.send({ type: 'log', level: 'error', message: `plugin message handler failed: ${error?.message ?? error}` }); }
      }
    },
    start: () => { channel.ready = true; for (const message of early.splice(0)) channel.deliver(message); }
  };
  return channel;
}

globalThis[SHARED] = {
  channel: () => {
    if (!loading) throw new Error('A built-in plugin asked for its channel outside of loading.');
    return loading;
  }
};

// The channel exists from the moment `load` arrives, so the messages sent right after it wait in it; the modules load one at a time, since a
// host asks for its channel while its top level runs.
async function load(channel, main) {
  if (!channel.open) return;
  loading = channel;
  try {
    await import(`${pathToFileURL(main).href}?instance=${encodeURIComponent(channel.key)}`);
    channel.start();
  } catch (error) {
    channel.send({ type: 'log', level: 'error', message: `plugin failed to load: ${error?.message ?? error}` });
    channel.exit(1);
  } finally { loading = null; }
}

process.on('disconnect', () => process.exit(0));
// A rejected promise nobody awaited is logged rather than ending the process, so one plugin's slip does not stop the others. A thrown
// exception still ends it (the app starts every built-in again), since the state it left behind is unknown.
process.on('unhandledRejection', error => { process.stderr.write(`unhandled rejection: ${error?.stack ?? error}\n`); });
process.on('message', envelope => {
  if (!envelope || typeof envelope !== 'object') return;
  if (envelope.op === 'load' && typeof envelope.key === 'string' && typeof envelope.main === 'string') {
    const channel = makeChannel(envelope.key);
    channels.set(envelope.key, channel);
    queue = queue.then(() => load(channel, envelope.main));
    return;
  }
  // The app gave up waiting for a plugin to stop: it is cut off here (its timers may linger until the process ends).
  if (envelope.op === 'kill') { channels.get(envelope.key)?.exit(1); return; }
  if (envelope.op === 'quit') { process.exit(0); return; }
  if (typeof envelope.to === 'string') channels.get(envelope.to)?.deliver(envelope.message);
});
