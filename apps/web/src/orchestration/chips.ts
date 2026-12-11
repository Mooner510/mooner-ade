// What a click on a chip in a chat's text does: an external link asks before it opens, a colour chip offers its formats, a file chip offers
// where to open the file. The chips only raise an event (Markdown.tsx); whichever screen is in front answers it. A project's workspace does so
// for its tabs (Workspace.tsx) and the orchestration screen for its conversation and reports (OrchestrationView.tsx), both through these hooks.
import { useEffect, useRef } from 'react';
import { api } from '../api';
import { COLOR_COPY_EVENT, colorCopyFormats, type ColorCopyTarget } from '../color-chip';
import { byLastUsed, FILE_EVENT, ideIcon, ideList, lastIde, rememberIde, type IdeInfo, type OpenTarget } from '../ide-open';
import type { QuickItem } from '../QuickInput';
import { copyText } from '../toast';
import { isRemote } from '../transport';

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
    window.addEventListener('ade:link', onLink); window.addEventListener(COLOR_COPY_EVENT, onColor);
    return () => { window.removeEventListener('ade:link', onLink); window.removeEventListener(COLOR_COPY_EVENT, onColor); };
  }, []);
}

// File chips of the orchestration screen. A file belongs to a runner's project, which is not on screen here, so the menu offers the editors
// of this computer and the file manager (the project's own editor tab is one "ADE 모드에서 열기" away). `projectOf` names the project a chip's
// path is resolved in: the chat that wrote it, or the runner whose folder holds it; with none, the path can still be copied.
// `inAde`: opens the file in ADE's own editor (the project's workspace, in ADE mode) with the folder it belongs to; without it the menu offers only this computer's editors.
export function useFileChips(isActive: () => boolean, projectOf: (target: OpenTarget) => { projectId: string; chatId?: string; root?: string } | null, pick: Pick, report: (cause: unknown) => void, inAde?: (folder: string, file: string, location: { line?: number; column?: number }) => Promise<void>) {
  const live = useRef({ isActive, projectOf, pick, report, inAde }); live.current = { isActive, projectOf, pick, report, inAde };
  useEffect(() => {
    const open = async (target: OpenTarget) => {
      const { pick, projectOf } = live.current, where = projectOf(target), kind = target.folder ? '폴더를' : '파일을';
      const ask = (here: NonNullable<typeof where>) => api<{ path: string; missing?: boolean; base?: string; editor?: { file: string; folder?: string }; open?: { browser: boolean; program: boolean } }>('ide/resolve', { projectId: here.projectId, path: target.path, chatId: here.chatId, editor: !target.folder });
      // The runner's project may not be open on this computer's server (after a restart): open it, then ask once more.
      const resolved = where ? await ask(where).catch(async () => where.root ? api('project/open', { path: where.root }).then(() => ask(where), () => null) : null) : null;
      if (!where || !resolved) { if (await pick(`${kind} 열 수 없어요.\n${target.path}`, [{ id: 'copy', label: '경로 복사', icon: 'copy' }, { id: 'cancel', label: '취소' }]) === 'copy') copyText(target.path); return; }
      if (resolved.missing) { if (await pick(`알 수 없는 ${target.folder ? '폴더' : '파일'}이에요. 이 경로에 없습니다.\n${resolved.path}`, [{ id: 'copy', label: '경로 복사', icon: 'copy' }, { id: 'cancel', label: '취소' }]) === 'copy') copyText(resolved.path); return; }
      const adeFolder = resolved.editor ? resolved.editor.folder ?? resolved.base : undefined, openInAde = live.current.inAde && adeFolder && resolved.editor ? live.current.inAde : undefined;
      // A click opens the file in ADE at once (Shift or Alt asks where, like the chat's chip): the menu stays for a folder, a file ADE cannot read and a remote device.
      if (openInAde && resolved.editor && adeFolder && !target.menu && !target.folder && !isRemote) { await openInAde(adeFolder, resolved.editor.file, { line: target.line, column: target.column }); return; }
      const { ides, fileManager } = isRemote ? { ides: [] as IdeInfo[], fileManager: '' } : await ideList().catch(() => ({ ides: [] as IdeInfo[], fileManager: '파일 관리자' })), last = lastIde();
      const choice = await pick(`${kind} 열까요?\n${target.line ? `${resolved.path}:${target.line}` : resolved.path}`, [
        ...(openInAde ? [{ id: 'ade', label: 'ADE에서 열기', icon: 'fileOpen' as const, divider: true }] : []),
        ...byLastUsed(ides).map(ide => ({ id: `ide:${ide.id}`, label: `${ide.label}에서 열기`, icon: ideIcon(ide), ...(ide.id === last && { detail: '마지막 사용' }) })),
        ...(!isRemote && resolved.open?.browser ? [{ id: 'browser', label: '브라우저에서 열기', icon: 'globe' as const }] : []),
        ...(!isRemote && resolved.open?.program ? [{ id: 'default', label: '기본 프로그램으로 열기', icon: 'externalLink' as const }] : []),
        ...(!isRemote ? [{ id: 'files', label: `${fileManager}에서 ${target.folder ? '폴더' : '위치'} 열기`, icon: 'folderOpen' as const }] : []), { id: 'copy', label: '경로 복사', icon: 'copy' }, { id: 'cancel', label: '취소' }]);
      if (choice === 'copy') copyText(resolved.path);
      else if (choice === 'ade' && openInAde && resolved.editor && adeFolder) await openInAde(adeFolder, resolved.editor.file, { line: target.line, column: target.column });
      else if (choice === 'files' || choice === 'browser' || choice === 'default' || choice?.startsWith('ide:')) {
        const ide = choice.startsWith('ide:') ? choice.slice(4) : choice;
        if (choice.startsWith('ide:')) rememberIde(ide);
        await api('ide/open', { projectId: where.projectId, ide, path: resolved.path, line: target.line, column: target.column, chatId: where.chatId });
      }
    };
    const onFile = (event: Event) => {
      const target = (event as CustomEvent<OpenTarget>).detail;
      if (live.current.isActive() && target && typeof target.path === 'string') void open(target).catch(cause => live.current.report(cause));
    };
    window.addEventListener(FILE_EVENT, onFile);
    return () => window.removeEventListener(FILE_EVENT, onFile);
  }, []);
}
