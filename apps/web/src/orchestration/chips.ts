// What a click on a chip in a chat's text does: an external link asks before it opens, a colour chip offers its formats, a file chip offers
// where to open the file. The chips only raise an event (Markdown.tsx); whichever screen is in front answers it. A project's workspace does so
// for its tabs (Workspace.tsx) and the orchestration screen for its conversation and reports (OrchestrationView.tsx), both through these hooks.
import { useEffect, useRef } from 'react';
import { api } from '../api';
import { COLOR_COPY_EVENT, colorCopyFormats, type ColorCopyTarget } from '../color-chip';
import { FILE_EVENT, type OpenTarget } from '../ide-open';
import { offerCopy, openFileTarget, type Resolved } from '../file-open';
import type { QuickItem } from '../QuickInput';
import { copyText } from '../toast';
import { LINK_EVENT } from '../ExternalLink';

type Pick = (title: string, items: QuickItem[]) => Promise<string | null>;

// Links and colour chips. `isActive`: only the screen in front answers (every project stays mounted behind it).
export function useLinkChips(isActive: () => boolean, pick: Pick) {
  const live = useRef({ isActive, pick }); live.current = { isActive, pick };
  useEffect(() => {
    // A link clicked in a terminal or a chat: warn, then open in the default browser, copy the address, or cancel.
    const onLink = (event: Event) => {
      const uri = (event as CustomEvent<string>).detail;
      if (!live.current.isActive() || typeof uri !== 'string') return;
      void live.current.pick(`외부 링크를 열까요? 신뢰할 수 있는 주소인지 확인하세요.\n${uri}`, [{ id: 'open', label: '기본 브라우저로 열기', icon: 'externalLink' }, { id: 'copy', label: '링크 복사', icon: 'copy' }, { id: 'cancel', label: '취소' }]).then(choice => {
        if (choice === 'open') window.open(uri, '_blank', 'noopener');
        else if (choice === 'copy') copyText(uri);
      });
    };
    const onColor = (event: Event) => {
      const detail = (event as CustomEvent<ColorCopyTarget>).detail;
      if (!live.current.isActive() || typeof detail?.label !== 'string') return;
      const formats = detail.color ? colorCopyFormats(detail.color) : undefined;
      const options = [{ id: 'original', label: '원문', detail: detail.label, icon: 'copy' as const }];
      if (formats) options.push({ id: 'hex', label: 'HEX', detail: formats.hex, icon: 'copy' }, { id: 'rgb', label: 'RGB (CSS)', detail: formats.rgb, icon: 'copy' });
      void live.current.pick('어떤 형식으로 복사할까요?', [...options, { id: 'cancel', label: '취소' }]).then(choice => {
        const format = options.find(option => option.id === choice);
        if (format) copyText(format.detail);
      });
    };
    window.addEventListener(LINK_EVENT, onLink); window.addEventListener(COLOR_COPY_EVENT, onColor);
    return () => { window.removeEventListener(LINK_EVENT, onLink); window.removeEventListener(COLOR_COPY_EVENT, onColor); };
  }, []);
}

// File chips of the orchestration screen. A file belongs to a runner's project, which is not on screen here, so the menu offers the editors
// of this computer and the file manager (the project's own editor tab is one "ADE 모드에서 열기" away). `projectOf` names the project a chip's
// path is resolved in (chip-paths.ts `chipProject`): the chat that wrote it, the runner whose folder holds it, or for a full path no runner
// holds (a report written to Documents) any runner's project; with none, the path can still be copied.
// `inAde`: opens the file in ADE's own editor (the project's workspace, in ADE mode) with the folder it belongs to; without it the menu offers only this computer's editors.
export function useFileChips(isActive: () => boolean, projectOf: (target: OpenTarget) => { projectId: string; chatId?: string; root?: string } | null, pick: Pick, report: (cause: unknown) => void, inAde?: (folder: string, file: string, location: { line?: number; column?: number }) => Promise<void>) {
  const live = useRef({ isActive, projectOf, pick, report, inAde }); live.current = { isActive, projectOf, pick, report, inAde };
  useEffect(() => {
    const open = async (target: OpenTarget) => {
      const { pick, projectOf } = live.current, where = projectOf(target), kind = target.folder ? '폴더를' : '파일을';
      const ask = (here: NonNullable<typeof where>) => api<Resolved>('ide/resolve', { projectId: here.projectId, path: target.path, chatId: here.chatId, editor: !target.folder });
      // The runner's project may not be open on this computer's server (after a restart): open it, then ask once more.
      const resolved = where ? await ask(where).catch(async () => where.root ? api('project/open', { path: where.root }).then(() => ask(where), () => null) : null) : null;
      if (!where || !resolved) return offerCopy(pick, `${kind} 열 수 없어요.\n${target.path}`, target.path);
      const adeFolder = resolved.editor ? resolved.editor.folder ?? resolved.base : undefined, openInAde = live.current.inAde, file = resolved.editor?.file;
      // The same menu as a chat's chip (file-open.ts): ADE, this computer's editors, the browser for an HTML page, the default program, the file manager.
      await openFileTarget({ target, resolved, pick,
        inAde: openInAde && adeFolder && file ? () => openInAde(adeFolder, file, { line: target.line, column: target.column }) : undefined,
        openWith: ide => api('ide/open', { projectId: where.projectId, ide, path: resolved.path, line: target.line, column: target.column, chatId: where.chatId }) });
    };
    const onFile = (event: Event) => {
      const target = (event as CustomEvent<OpenTarget>).detail;
      if (live.current.isActive() && target && typeof target.path === 'string') void open(target).catch(cause => live.current.report(cause));
    };
    window.addEventListener(FILE_EVENT, onFile);
    return () => window.removeEventListener(FILE_EVENT, onFile);
  }, []);
}
