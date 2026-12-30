import { createChannel, createHandshake, keyPair } from '../desktop/src/vendor/noise.js';

export const SUBPROTOCOL = 'mooner-ade.v1';
export const FRAME_LIMIT = 64 * 1024;
const MESSAGE_LIMIT = 48 * 1024;
export const CHUNK = 16 * 1024;
export const COMMAND_LIMIT = 8 * 1024;
export const WIRE_VERSION = 'cli-1';
export const record = Object.freeze({
  RUN: 1, INPUT: 2, EOF: 3, RESIZE: 4, PING: 5,
  STDOUT: 6, STDERR: 7, EXIT: 8, ERROR: 9, PONG: 10,
  REQUEST: 11, RESULT: 12
});


export async function secureLink(link, { initiator, session, hostId, clientId, hostKey }) {
  const prologue = Buffer.from(`mooner-ade.cli.v1|${hostId}|${clientId}`);
  const handshake = createHandshake({
    initiator, prologue, s: keyPair(Buffer.from(session.key, 'base64')), rs: hostKey
  });
  const binary = async () => {
    const item = await link.messages.next();
    if (item.done) {
      throw new Error('The Hub link closed before a result arrived.');
    }
    if (!item.value[1]) throw new Error('Invalid CLI relay frame.');
    return item.value[0];
  };
  const timer = setTimeout(link.destroy, 15_000);
  try {
    if (initiator) {
      await link.send(handshake.writeMessage());
      if (handshake.readMessage(await binary()).length) throw new Error('Invalid CLI handshake.');
    } else {
      if (handshake.readMessage(await binary()).length) throw new Error('Invalid CLI handshake.');
      await link.send(handshake.writeMessage());
    }
  } finally {
    clearTimeout(timer);
  }

  const channel = createChannel(handshake.split(), { maxMessage: MESSAGE_LIMIT });
  return {
    async send(type, payload = Buffer.alloc(0)) {
      const data = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
      // All CLI records fit in one Noise frame. Seal and enqueue before another sender can run.
      const [frame] = channel.seal(Buffer.concat([Buffer.from([type]), data]));
      await link.send(frame);
    },
    async receive() {
      const data = channel.open(await binary());
      if (!data?.length) throw new Error('Invalid CLI record.');
      return { type: data[0], data: data.subarray(1) };
    }
  };
}

export const bytes = data => JSON.parse(data.toString('utf8'));
export const isSize = value => Number.isSafeInteger(value) && value >= 1 && value <= 1000;
export const size = ({ columns, rows }) => ({
  cols: isSize(columns) ? columns : 80,
  rows: isSize(rows) ? rows : 24
});
