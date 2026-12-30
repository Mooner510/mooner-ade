import { dial, secureLink, record, bytes } from './link.mjs';

export async function openHost(hub, host, signal) {
  if (!host.online) throw new Error('The CLI host is offline.');
  const session = hub.get();
  const link = await dial(hub, `/v1/connect/${host.id}?mode=session`, signal);
  try {
    const channel = await secureLink(link, {
      initiator: true, session, hostId: host.id, clientId: session.id, hostKey: Buffer.from(host.key, 'base64')
    });
    return { link, channel };
  } catch (error) {
    link.close();
    throw error;
  }
}

export async function callHost(hub, host, request, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const { link, channel } = await openHost(hub, host, deadline);
  try {
    await channel.send(record.REQUEST, request);
    const { type, data } = await channel.receive();
    if (type === record.ERROR) throw new Error(bytes(data).message);
    if (type !== record.RESULT) throw new Error('The host sent an invalid response.');
    return bytes(data);
  } finally {
    link.close();
  }
}
