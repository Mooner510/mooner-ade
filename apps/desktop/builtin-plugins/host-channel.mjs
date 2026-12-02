// How a built-in plugin's host talks to MoonerADE. The built-ins share one Node process (shared-host.mjs): there each host gets a channel of its
// own and the messages travel in envelopes. Started on its own (`node host.mjs`, as the tests do) the channel is the process's own IPC.
const SHARED = Symbol.for('ade.builtinHost');

export function hostChannel() {
  const shared = globalThis[SHARED];
  if (shared) return shared.channel();
  // The app is gone (crash, kill): nothing is left for this host to serve, and its listeners would keep it alive for good.
  process.on('disconnect', () => process.exit(0));
  return {
    send: message => { if (process.send) process.send(message); },
    onMessage: handler => { process.on('message', handler); },
    exit: code => process.exit(code)
  };
}
