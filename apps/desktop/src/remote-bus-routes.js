// Which connection the agent bus uses to a PC this one connected to, and under what scope (docs/AGENT_BUS.md "연결을 고르는 규칙"). Free of Electron.
//
// A PC can be reached two ways at once: the window open on it (control) and the message link kept in the background (remote-peer-links.js). One rule for
// both directions, and the same one the other PC's remote plugin uses for its sessions: the message link wins, and a pairing that keeps a message link
// is `peer` for the bus also while only its window is up. Otherwise a request that came in over the window was refused (control is off until turned on)
// while the same PC's link was allowed, and the PC's switch flipped whenever a window opened or closed.
import { keepsLink } from './remote-peer-links.js';

// `windows`: hostId -> { link } of the open remote windows.
export function createBusRoutes({ remote, peerLinks, windows }) {
  const scopeOf = hostId => keepsLink(remote.pairedHost(hostId)) ? 'peer' : 'control';
  const usable = link => link?.open === true && link.hello?.scope === 'control' && link.hello.features?.includes('bus') === true;
  const windowLinks = () => [...windows].filter(([, { link }]) => usable(link)).map(([hostId]) => ({ id: hostId, name: remote.pairedHost(hostId)?.name ?? '', scope: scopeOf(hostId) }));
  return {
    // The PCs whose chats the bus may reach now, each once. Named by the pairing, not by what the PC says.
    links() { const kept = peerLinks.open(); return [...kept, ...windowLinks().filter(item => !kept.some(other => other.id === item.id))]; },
    call(hostId, action, input, ms = 30_000) {
      if (peerLinks.open().some(item => item.id === hostId)) return peerLinks.call(hostId, action, input, ms);
      const link = windows.get(hostId)?.link;
      if (usable(link)) return link.call(`bus/${action}`, input, ms);
      return Promise.reject(Object.assign(new Error('그 PC와 연결되어 있지 않습니다.'), { code: 'NOT_CONNECTED' }));
    },
    // Who a request that arrived over a window's link is from. Only a link with control, to a PC that offers the bus, may ask; everything else is refused.
    windowPeer(hostId, link) {
      if (link?.hello?.scope !== 'control' || !link.hello.features?.includes('bus')) throw Object.assign(new Error('이 연결에서는 허용되지 않습니다.'), { code: 'FORBIDDEN' });
      return { id: `h:${hostId}`, name: remote.pairedHost(hostId)?.name ?? '', scope: scopeOf(hostId) };
    }
  };
}
