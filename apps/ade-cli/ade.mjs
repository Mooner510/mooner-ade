#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createHubSession } from './hub.mjs';
import { cleanLabel as clean, findCommandHost, listCommandHosts } from './hosts.mjs';
import { bytes, CHUNK, COMMAND_LIMIT, dial, record, secureLink, size } from './link.mjs';

const usage = `ADE CLI

  ade login [--name NAME]             Sign in as a command client
  ade login --host [--name NAME]      Register this PC as a command host
  ade logout [--host]                 Revoke this CLI registration
  ade host                            Accept commands until stopped
  ade hosts [--json]                  List command hosts on your Hub account
  ade run HOST [-t|--tty] [--cwd DIR] -- "COMMAND"
                                      Run one command and return its exit status

HOST is the ID or name from ade hosts. COMMAND uses the host's shell.
`;

const write = (stream, data) => new Promise((resolve, reject) => {
  stream.write(data, error => error ? reject(error) : resolve());
});

function options(args, flags = {}, allowPositionals = false) {
  return parseArgs({ args, options: flags, allowPositionals });
}


function connectInput(channel, link, tty) {
  const { stdin, stdout } = process;
  const raw = tty && stdin.isTTY;
  const previousRaw = stdin.isRaw;
  let stopped = false, pending = Promise.resolve();
  const onData = data => {
    stdin.pause();
    pending = pending.then(async () => {
      for (let start = 0; !stopped && start < data.length; start += CHUNK) {
        await channel.send(record.INPUT, data.subarray(start, start + CHUNK));
      }
      if (!stopped && !stdin.readableEnded) stdin.resume();
    }).catch(link.destroy);
  };
  const onEnd = () => { pending.then(() => !stopped && channel.send(record.EOF)).catch(link.destroy); };
  const onResize = () => { channel.send(record.RESIZE, size(stdout)).catch(link.destroy); };
  if (raw) stdin.setRawMode(true);
  if (tty) stdout.on('resize', onResize);
  if ((stdin.isTTY && !tty) || stdin.readableEnded) onEnd();
  else {
    stdin.on('data', onData);
    stdin.once('end', onEnd);
    stdin.on('error', link.destroy);
    stdin.resume();
  }
  return () => {
    stopped = true;
    stdin.off('data', onData);
    stdin.off('end', onEnd);
    stdin.off('error', link.destroy);
    stdout.off('resize', onResize);
    stdin.pause();
    if (raw) stdin.setRawMode(previousRaw);
  };
}

async function run(hub, args, signal) {
  const divider = args.indexOf('--');
  if (divider < 0 || args.length !== divider + 2) throw new Error('Pass one host-shell command string after --. See ade --help.');
  const { values, positionals } = options(args.slice(0, divider), {
    tty: { type: 'boolean', short: 't' }, cwd: { type: 'string' }
  }, true);
  const [target] = positionals, command = args[divider + 1];
  if (positionals.length !== 1 || !command.trim() || Buffer.byteLength(command) > COMMAND_LIMIT) {
    throw new Error('Provide one host and a command of up to 8 KiB.');
  }
  const tty = values.tty === true;
  const host = await findCommandHost(hub, target);
  const session = hub.get();
  const link = await dial(hub, `/v1/connect/${host.id}?mode=session`, signal);
  let disconnectInput, heartbeat;
  try {
    const channel = await secureLink(link, {
      initiator: true, session, hostId: host.id, clientId: session.id, hostKey: Buffer.from(host.key, 'base64')
    });
    await channel.send(record.RUN, { command, tty, cwd: values.cwd, ...size(process.stdout) });
    disconnectInput = connectInput(channel, link, tty);
    heartbeat = setInterval(() => { channel.send(record.PING).catch(link.destroy); }, 20_000);
    for (;;) {
      const { type, data } = await channel.receive();
      switch (type) {
        case record.STDOUT: await write(process.stdout, data); break;
        case record.STDERR: await write(process.stderr, data); break;
        case record.PONG: break;
        case record.EXIT: {
          const { code } = bytes(data);
          if (!Number.isInteger(code)) throw new Error('The host returned an invalid exit status.');
          return code;
        }
        case record.ERROR: throw new Error(clean(String(bytes(data)?.message ?? 'Command failed.')));
        default: throw new Error('The host sent an invalid command result.');
      }
    }
  } finally {
    clearInterval(heartbeat);
    disconnectInput?.();
    link.close();
  }
}

async function main([action, ...args], signal) {
  if (action === undefined || ['--help', '-h', 'help'].includes(action)) {
    console.log(usage.trimEnd());
    return;
  }
  if (!['login', 'logout', 'host', 'hosts', 'run'].includes(action)) throw new Error('Unknown command. See ade --help.');
  const auth = ['login', 'logout'].includes(action);
  const flags = auth ? options(args, {
    host: { type: 'boolean' }, ...(action === 'login' && { name: { type: 'string' } })
  }).values : {};
  const role = action === 'host' || flags.host ? 'host' : 'client';
  const hub = createHubSession(role);
  try {
    switch (action) {
      case 'login': {
        const session = await hub.login(flags.name, (url, code) => {
          console.error(`Open ${url}\nSign in to your Hub account and approve code ${code}.`);
        }, signal);
        console.error(`Signed in as ${clean(session.account)} (${role}).`);
        break;
      }
      case 'logout':
        await hub.logout();
        console.error(`Signed out (${role}).`);
        break;
      case 'host': {
        options(args);
        const { serveHost } = await import('./host.mjs');
        await serveHost(hub, signal, console.error);
        break;
      }
      case 'hosts': {
        const { values } = options(args, { json: { type: 'boolean' } });
        const hosts = (await listCommandHosts(hub)).map(({ id, name, online }) => ({ id, name, online }));
        if (values.json) console.log(JSON.stringify(hosts));
        else for (const { id, name, online } of hosts) console.log(`${id}\t${online ? 'online' : 'offline'}\t${name}`);
        break;
      }
      case 'run': return await run(hub, args, signal);
    }
  } finally {
    hub.close();
  }
}

const controller = new AbortController();
const interrupt = () => { process.exitCode = 130; controller.abort(); };
const terminate = () => { process.exitCode = 143; controller.abort(); };
process.on('SIGINT', interrupt);
process.on('SIGTERM', terminate);
process.stdout.on('error', () => { controller.abort(); process.exitCode ||= 1; });
try {
  const status = await main(process.argv.slice(2), controller.signal);
  if (!controller.signal.aborted && status !== undefined) process.exitCode = status;
} catch (error) {
  if (!controller.signal.aborted) {
    console.error(`ade: ${clean(error.message)}`);
    process.exitCode = 1;
  }
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', terminate);
}
