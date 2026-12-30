import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, chmodSync, constants } from 'node:fs';
import { PassThrough } from 'node:stream';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ignoreSocketErrors } from '../local-server/src/pty-safety.js';
import { resolveShell } from '../local-server/src/shells.js';
import { ID } from './hub.mjs';
import { conversations, provider } from './conversations.mjs';
import { runClaudeCode } from './claude-code.mjs';
import { bytes, CHUNK, COMMAND_LIMIT, dial, isSize, record, requireRuntime, secureLink, WIRE_VERSION } from './link.mjs';

const MAX_COMMANDS = 4;
const MAX_RUNTIME = 12 * 60 * 60_000;

function launch(input, pty) {
  const windows = process.platform === 'win32';
  const env = { ...process.env };
  delete env.ADE_CLI_STATE_DIR;
  const cwd = resolve(input.cwd ?? '.');
  const shell = resolveShell().path;
  let args = ['-lc', input.command];
  if (input.shell) {
    args = windows ? ['-NoLogo'] : ['-l'];
  } else if (windows) {
    // Preserve PowerShell quoting across CreateProcess and propagate the last native exit status.
    const script = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$global:LASTEXITCODE = 0
${input.command}
$adeSuccess = $?
if ($adeSuccess) { exit 0 }
if ($LASTEXITCODE) { exit $LASTEXITCODE }
exit 1
`;
    args = ['-NoLogo', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  }
  if (input.tty) {
    const child = pty.spawn(shell, args, {
      cwd, env, name: 'xterm-256color', cols: input.cols, rows: input.rows, useConptyDll: windows
    });
    ignoreSocketErrors(child);
    const output = new PassThrough({ highWaterMark: 64 * 1024 });
    const exited = new Promise(resolveExit => {
      child.onExit(({ exitCode, signal }) => {
        output.end();
        resolveExit(signal ? 128 + signal : exitCode);
      });
    });
    child.onData(data => { if (!output.write(data)) child.pause(); });
    output.on('drain', () => child.resume());
    return {
      output: [[record.STDOUT, output]], exited,
      input: data => child.write(data), eof: () => child.write(windows ? '\x1a\r' : '\x04'),
      resize: ({ cols, rows }) => child.resize(cols, rows),
      stop: () => { try { child.kill(windows ? undefined : 'SIGKILL'); } catch { /* exited */ } }
    };
  }
  const child = spawn(shell, args, { cwd, env, windowsHide: true, detached: !windows });
  child.stdin.on('error', () => {});
  const exited = new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolveExit(code ?? signalExit(signal)));
  });
  return {
    output: [[record.STDOUT, child.stdout], [record.STDERR, child.stderr]], exited,
    async input(data) { if (!child.stdin.destroyed && !child.stdin.write(data)) await once(child.stdin, 'drain'); },
    eof: () => child.stdin.end(),
    stop() {
      if (!child.pid) return;
      if (windows) {
        execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
      }
    }
  };
}

function signalExit(signal) {
  return { SIGINT: 130, SIGKILL: 137, SIGTERM: 143, SIGHUP: 129 }[signal] ?? 1;
}

function runOptions(frame) {
  if (frame.type !== record.RUN) throw new Error('Expected one command.');
  const input = bytes(frame.data);
  if (input?.shell === true && input.tty === true && isSize(input.cols) && isSize(input.rows)) {
    return { shell: true, tty: true, cols: input.cols, rows: input.rows };
  }
  if (typeof input?.command !== 'string' || !input.command.trim() || input.command.includes('\0') ||
      Buffer.byteLength(input.command) > COMMAND_LIMIT || typeof input.tty !== 'boolean' ||
      (input.cwd !== undefined && (typeof input.cwd !== 'string' || !input.cwd || input.cwd.includes('\0') || input.cwd.length > 4096)) ||
      (input.tty && (!isSize(input.cols) || !isSize(input.rows)))) throw new Error('Invalid command options.');
  return input;
}

async function outputTo(channel, type, stream) {
  for await (const data of stream) {
    for (let i = 0; i < data.length; i += CHUNK) await channel.send(type, data.subarray(i, i + CHUNK));
  }
}

async function commandInput(channel, child, tty, signal) {
  let eof = false;
  const decoder = new TextDecoder();
  while (!signal.aborted) {
    const { type, data } = await channel.receive();
    switch (type) {
      case record.INPUT:
        if (eof || data.length > CHUNK) throw new Error('Invalid command input.');
        // Keep UTF-8 characters that span PTY input frames intact.
        await child.input(tty ? decoder.decode(data, { stream: true }) : data);
        break;
      case record.EOF:
        if (!eof) {
          eof = true;
          if (tty) await child.input(decoder.decode());
          child.eof();
        }
        break;
      case record.RESIZE: {
        const dimensions = bytes(data);
        if (tty && isSize(dimensions?.cols) && isSize(dimensions?.rows)) child.resize(dimensions);
        break;
      }
      case record.PING:
        await channel.send(record.PONG);
        break;
      default:
        throw new Error('Invalid command record.');
    }
  }
}

function hostRequest(store, access, input) {
  switch (input?.op) {
    case 'alias': return { alias: store.getProfile().alias };
    case 'profile': return { ...store.getProfile(), ...access };
    case 'profile/save': return { ...store.setProfile(input), ...access };
    case 'messages': return store.list(input.provider, input.before);
    case 'send':
      if (provider(input.provider) === 'code' && !access.code) throw new Error('Claude Code is disabled on this host.');
      return store.send(input.provider, input.id, input.text);
    default: throw new Error('Invalid CLI host request.');
  }
}

async function serve(hub, request, pty, signal, store, access) {
  const link = await dial(hub, `/v1/relay/${request.relayId}`, signal);
  let channel, child, finished = false, deadline;
  try {
    channel = await secureLink(link, {
      initiator: false, session: hub.get(), hostId: hub.get().id, clientId: request.device.id
    });
    deadline = setTimeout(link.destroy, 15_000);
    const frame = await channel.receive();
    clearTimeout(deadline);
    if (frame.type === record.REQUEST) {
      try {
        await channel.send(record.RESULT, hostRequest(store, access, bytes(frame.data)));
      } catch (error) {
        const message = error.code || error instanceof SyntaxError ? 'The host could not complete the request.' : error.message;
        await channel.send(record.ERROR, { message }).catch(() => {});
      }
      return;
    }
    if (!access.commands) {
      await channel.send(record.ERROR, { message: 'This host accepts messages only.' });
      return;
    }
    const input = runOptions(frame);
    deadline = setTimeout(link.destroy, MAX_RUNTIME);
    signal.throwIfAborted();
    child = launch(input, pty);
    const result = Promise.all([
      child.exited.then(code => { finished = true; return code; }),
      ...child.output.map(([type, stream]) => outputTo(channel, type, stream))
    ]);
    const disconnected = once(link.ws, 'close').then(() => { throw new Error('The Hub link closed.'); });
    const [code] = await Promise.race([result, disconnected, commandInput(channel, child, input.tty, signal)]);
    await channel.send(record.EXIT, { code: Number.isInteger(code) ? code : 1 });
  } catch (error) {
    if (channel && !signal.aborted) {
      const startFailed = !child || ['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code);
      const message = startFailed ? 'The host could not start the command. Check the command and working directory.' : 'The command was interrupted.';
      await channel.send(record.ERROR, { message }).catch(() => {});
    }
  } finally {
    clearTimeout(deadline);
    if (!finished) child?.stop();
    link.close();
  }
}

async function control(hub, pty, signal, log, store, access) {
  const link = await dial(hub, '/v1/host', signal);
  const jobs = new Map();
  const { name, id } = hub.get();
  const send = value => link.send(JSON.stringify(value));
  let heard = Date.now(), closed;
  link.ws.once('close', (code) => { closed = code; });
  const heartbeat = setInterval(() => {
    if (Date.now() - heard > 45_000) link.destroy();
    else send({ type: 'ping' }).catch(link.destroy);
  }, 15_000);
  try {
    // The Hub's desktop-only gate refuses phone, pairing and remote-screen connection requests.
    await send({ type: 'presence', gate: 'bus', host: { name, platform: process.platform, version: WIRE_VERSION } });
    log(`${name} is online (${id}).`);
    for await (const [data, binary] of link.messages) {
      if (binary) continue;
      heard = Date.now();
      const message = JSON.parse(data.toString('utf8'));
      if (message?.type === 'revoke') {
        for (const job of jobs.values()) if (job.deviceId === message.deviceId) job.controller.abort();
        continue;
      }
      if (message?.type !== 'relay/open' || typeof message.relayId !== 'string' || !ID.test(message.relayId)) continue;
      const { relayId, mode, device } = message;
      if (mode !== 'session' || device?.kind !== 'desktop' || typeof device.id !== 'string' || !ID.test(device.id)) {
        await send({ type: 'relay/reject', relayId, reason: 'bad-mode' });
      } else if (jobs.size >= MAX_COMMANDS) {
        await send({ type: 'relay/reject', relayId, reason: 'busy' });
      } else if (!jobs.has(relayId)) {
        const controller = new AbortController();
        const job = { controller, deviceId: device.id };
        jobs.set(relayId, job);
        job.done = serve(hub, message, pty, controller.signal, store, access).catch(() => {}).finally(() => jobs.delete(relayId));
      }
    }
    if (closed === 4003) throw Object.assign(new Error('The Hub revoked this host. Sign in again.'), { status: 401 });
    if (closed === 4009) throw Object.assign(new Error('Another ade host process connected with this registration.'), { status: 409 });
  } finally {
    clearInterval(heartbeat);
    link.destroy();
    const running = [...jobs.values()];
    for (const job of running) job.controller.abort();
    await Promise.all(running.map(job => job.done));
  }
}

export async function serveHost(hub, signal, log, access = { commands: true, code: false }) {
  const scope = `${hub.origin}|${hub.get().id}`;
  let pty;
  if (access.commands) {
    try {
      if (process.platform === 'darwin') {
        const root = dirname(requireRuntime.resolve('node-pty/package.json'));
        const helper = join(root, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper');
        // A fresh pnpm install can lose the executable bit on the macOS prebuild.
        try { accessSync(helper, constants.X_OK); } catch (error) {
          if (error.code !== 'ENOENT') chmodSync(helper, 0o755);
        }
      }
      pty = requireRuntime('node-pty');
    } catch { throw new Error('Could not load the native PTY module. Reinstall ADE CLI for this platform.'); }
  }
  const store = conversations(scope);
  const worker = new AbortController();
  const workerSignal = AbortSignal.any([signal, worker.signal]);
  const code = access.code && runClaudeCode(store, workerSignal, log).catch(error => {
    if (!workerSignal.aborted) {
      access.code = false;
      log(`Claude Code worker stopped: ${error.message}`);
    }
  });
  try {
    while (!signal.aborted) {
      try {
        await control(hub, pty, signal, log, store, access);
        if (!signal.aborted) log('Hub connection closed. Reconnecting…');
      } catch (error) {
        if (signal.aborted) return;
        if ([401, 403, 409].includes(error.status)) throw error;
        log(`${error.message} Reconnecting…`);
      }
      if (!signal.aborted) await delay(3000, undefined, { signal });
    }
  } finally {
    worker.abort();
    await code;
    store.close();
  }
}
