// The built-in plugins run in one shared Node process (builtin-plugins/shared-host.mjs) instead of one each. To the plugin manager each
// still looks like its own child process: `spawn` returns a stand-in with the parts of a ChildProcess it uses (`send`, `connected`,
// `exitCode`, `kill`, the `message`, `exit` and `error` events), and the real process is started with the first plugin and ended after the last.
// If the shared process dies, every built-in in it exits with its code, and the manager restarts each as it would a host of its own.
import { EventEmitter } from 'node:events';

export function createSharedHost({ launch, killAfterMs = 2000 }) {
  let current = null, sequence = 0;

  function start() {
    const proc = launch(), members = new Map();
    const group = { proc, members, quitting: false };
    proc.on('message', envelope => {
      const member = members.get(envelope?.from);
      if (!member) return;
      if (Object.hasOwn(envelope, 'exit')) member.ended(Number.isInteger(envelope.exit) ? envelope.exit : 1);
      else member.emit('message', envelope.message);
    });
    proc.on('error', error => { for (const member of members.values()) member.emit('error', error); });
    proc.on('exit', (code, signal) => {
      if (current === group) current = null;
      for (const member of [...members.values()]) member.ended(code ?? 1, signal);
    });
    return group;
  }
  const alive = group => group && !group.quitting && group.proc.exitCode === null && group.proc.signalCode == null && group.proc.connected;

  function spawn({ id, main }) {
    if (!alive(current)) current = start();
    const group = current, { proc, members } = group, key = `${id}#${++sequence}`;
    const member = new EventEmitter();
    Object.assign(member, {
      id, pid: proc.pid, connected: true, exitCode: null, signalCode: null,
      send(message, done) {
        if (!member.connected || !proc.connected) { done?.(new Error('The plugin is not running.')); return false; }
        return proc.send({ to: key, message }, done);
      },
      kill() {
        if (member.exitCode !== null) return true;
        if (proc.connected) proc.send({ op: 'kill', key });
        // A plugin cut off this way leaves the process to the others; if the process does not answer, the stand-in ends anyway.
        setTimeout(() => member.ended(1), killAfterMs).unref?.();
        return true;
      },
      // A stand-in always ends with an exit code (1 when the process was killed by a signal), so `exitCode !== null` means it is gone.
      ended(code, signal = null) {
        if (member.exitCode !== null) return;
        member.connected = false; member.exitCode = code ?? 1; member.signalCode = signal;
        members.delete(key);
        member.emit('exit', member.exitCode, signal);
        // The last built-in stopped: the process goes too, and the next start launches a new one.
        if (!members.size && alive(group)) { group.quitting = true; proc.send({ op: 'quit' }); setTimeout(() => { if (proc.exitCode === null) proc.kill(); }, killAfterMs).unref?.(); }
      }
    });
    members.set(key, member);
    proc.send({ op: 'load', key, main });
    return member;
  }

  return { spawn, process: () => current?.proc ?? null };
}
