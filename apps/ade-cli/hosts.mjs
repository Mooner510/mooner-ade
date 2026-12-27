import { stripVTControlCharacters } from 'node:util';
import { HOST_PREFIX, ID } from './hub.mjs';
import { WIRE_VERSION } from './wire.mjs';

export const cleanLabel = text => stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}]/gu, '');

export async function listCommandHosts(hub) {
  const { hosts } = await hub.request('/v1/hosts');
  if (!Array.isArray(hosts)) throw new Error('The Hub returned an invalid host list.');
  return hosts.filter(item => typeof item?.id === 'string' && ID.test(item.id) &&
    typeof item.name === 'string' && item.name.startsWith(HOST_PREFIX) &&
    (!item.online || item.version === WIRE_VERSION) && typeof item.key === 'string' &&
    /^[A-Za-z0-9+/]{43}=$/.test(item.key)).map(item => ({
    id: item.id, name: cleanLabel(item.name.slice(HOST_PREFIX.length)), online: item.online === true, key: item.key
  }));
}


export async function findCommandHost(hub, target) {
  const available = await listCommandHosts(hub);
  const matches = available.find(host => host.id === target);
  const names = matches ? [matches] : available.filter(host => host.name === target);
  if (names.length > 1) throw new Error('Several hosts have that name. Use the host ID.');
  const host = names[0];
  if (!host) throw new Error('No CLI host matched. List the hosts on this Hub account.');
  if (!host.online) throw new Error('The CLI host is offline.');
  return host;
}
