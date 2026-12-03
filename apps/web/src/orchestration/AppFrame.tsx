// A running app of this computer, live inside a report (server: orchestration/app-frame.js). The window may only frame ADE itself, so the app
// is shown through ADE's own page that frames that one address; the server checked it when the block was published and checks it again there.
// The inner frame needs a browser with `credentialless` frames (the app gets a fresh, empty context: ADE's session never reaches it). Without
// that, the block is a link. On a remote device the app runs on the PC, whose loopback address means nothing here: the block says so and offers
// the address to copy.
import { memo, useState } from 'react';
import { Icon, IconButton } from '../Icon';
import { copyText } from '../toast';
import { isRemote } from '../transport';

const framed = () => !isRemote && 'credentialless' in HTMLIFrameElement.prototype;

export const AppFrame = memo(function AppFrame({ url, title }: { url: string; title?: string }) {
  const [turn, setTurn] = useState(0), label = title || '실행 중인 앱', where = url.replace(/^http:\/\//, '').replace(/\/$/, '');
  const open = () => window.dispatchEvent(new CustomEvent('ade:link', { detail: url }));
  return <figure className="orch-app">
    <figcaption><Icon name="globe" size={13} /><b>{label}</b><small data-tip-overflow="">{where}</small>
      {framed() && <IconButton icon="refresh" label="새로고침" onClick={() => setTurn(value => value + 1)} />}
      {isRemote ? <IconButton icon="copy" label="주소 복사" onClick={() => copyText(url)} /> : <IconButton icon="externalLink" label="브라우저에서 열기" onClick={open} />}</figcaption>
    {isRemote && <p className="orch-app-away">PC에서 실행 중인 앱이에요. PC에서 열어 주세요.</p>}
    {framed() && <iframe key={turn} title={label} loading="lazy" referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-modals" src={`/orch-app-frame.html?${new URLSearchParams({ url })}`} />}
  </figure>;
});
