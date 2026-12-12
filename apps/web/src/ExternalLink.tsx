// A link out of ADE: it never navigates by itself, it asks the screen in front to warn first and open it in the browser (orchestration/chips.ts
// useLinkChips answers LINK_EVENT, for a project's tabs and for the orchestration screen alike). Everything that shows such a link goes through here.
import type { ComponentProps } from 'react';
import { Icon } from './Icon';

export const LINK_EVENT = 'ade:link';
export const openLink = (url: string) => { window.dispatchEvent(new CustomEvent(LINK_EVENT, { detail: url })); };

export function ExternalLink({ href, children, ...props }: Omit<ComponentProps<'a'>, 'href' | 'onClick' | 'rel'> & { href: string }) {
  return <a {...props} href={href} rel="noreferrer noopener" onClick={event => { event.preventDefault(); openLink(href); }}>{children}</a>;
}

// A page published on claude.ai, as a card: in a chat's thread (ChatPane, the call that published it) and on the orchestration board (Pages.tsx, a
// task's pages). `label`: who or what made it; `detail`: a line under the title; `broken`: an address that cannot be opened (a card that says so).
export function ArtifactLink({ url, label, title, detail, broken }: { url: string; label: string; title: string; detail?: string; broken?: boolean }) {
  const body = <>
    <span className="icon material-symbols-outlined" aria-hidden="true">article</span>
    <span className="chat-artifact-text">
      <small>{label}</small>
      <strong>{title}</strong>
      {detail && <em>{detail}</em>}
      {broken && <p className="usage-note">이 아티팩트 링크는 만료되었거나 잘못된 주소입니다.</p>}
    </span>
    {!broken && <span className="chat-artifact-open">열기<Icon name="externalLink" size={13} /></span>}
  </>;
  return broken ? <div className="chat-artifact">{body}</div> : <ExternalLink className="chat-artifact" href={url}>{body}</ExternalLink>;
}
