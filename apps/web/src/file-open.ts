// What happens once a clicked file chip's path is found (ide-open.ts `requestOpen`): one menu of where to open it, the same in a project's chat
// (Workspace.tsx) and on the orchestration screen (orchestration/chips.ts). What differs between them stays theirs and is passed in:
//   how the path is found (a project's own chat; the runner's project, opened again when the server closed it),
//   whether ADE can open it here (a remote device, a read-only view, the project's tab or another folder's), and
//   `direct`: a click opens the file in ADE at once, Shift or Alt asks where. The board wants that (its chips name a runner's files, read there and then);
//   a chat keeps asking, its users pick an editor each time.
import { byLastUsed, ideIcon, ideList, lastIde, rememberIde, type IdeInfo, type IdeList, type OpenTarget } from './ide-open';
import type { QuickItem } from './QuickInput';
import { copyText } from './toast';
import { isRemote } from './transport';

export type Resolved = { path: string; missing?: boolean; base?: string; open?: { browser: boolean; program: boolean }; editor?: { file: string; folder?: string } };
type Pick = (title: string, items: QuickItem[]) => Promise<string | null>;

// A path that cannot be opened: offer to copy it.
export async function offerCopy(pick: Pick, title: string, path: string) {
  if (await pick(title, [{ id: 'copy', label: '경로 복사', icon: 'copy' }, { id: 'cancel', label: '취소' }]) === 'copy') copyText(path);
}

// A remote device cannot see this computer's screen: its editors, browser, default program and file manager would open out of sight, so only ADE and the path are offered.
export const editorsHere = (): Promise<IdeList> => isRemote ? Promise.resolve({ ides: [] as IdeInfo[], fileManager: '' }) : ideList().catch(() => ({ ides: [] as IdeInfo[], fileManager: '파일 관리자' }));

export async function openFileTarget({ target, resolved, pick, editors, inAde, openWith, direct = false }: {
  target: OpenTarget; resolved: Resolved; pick: Pick;
  // The editors of this computer, when the caller already asked for them (in parallel with finding the path).
  editors?: Promise<IdeList>;
  // Opens it in ADE's own editor, when this screen can.
  inAde?: () => Promise<void> | void;
  // Opens it with an editor of this computer, the browser ('browser'), the default program ('default') or the file manager ('files').
  openWith(ide: string): Promise<unknown>;
  direct?: boolean;
}) {
  const { path } = resolved, kind = target.folder ? '폴더를' : '파일을';
  if (resolved.missing) return offerCopy(pick, `알 수 없는 ${target.folder ? '폴더' : '파일'}이에요. 이 경로에 없습니다.\n${path}`, path);
  // The menu stays for a folder, a remote device and a Shift or Alt click.
  if (direct && inAde && !target.menu && !target.folder && !isRemote) { await inAde(); return; }
  const { ides, fileManager } = await (editors ?? editorsHere()), last = lastIde();
  const choice = await pick(`${kind} 열까요?\n${target.line ? `${path}:${target.line}` : path}`, [
    ...(inAde ? [{ id: 'ade', label: 'ADE에서 열기', icon: 'fileOpen' as const, divider: true }] : []),
    ...byLastUsed(ides).map(ide => ({ id: `ide:${ide.id}`, label: `${ide.label}에서 열기`, icon: ideIcon(ide), ...(ide.id === last && { detail: '마지막 사용' }) })),
    ...(!isRemote && resolved.open?.browser ? [{ id: 'browser', label: '브라우저에서 열기', icon: 'globe' as const }] : []),
    ...(!isRemote && resolved.open?.program ? [{ id: 'default', label: '기본 프로그램으로 열기', icon: 'externalLink' as const }] : []),
    ...(!isRemote ? [{ id: 'files', label: `${fileManager}에서 ${target.folder ? '폴더' : '위치'} 열기`, icon: 'folderOpen' as const }] : []),
    { id: 'copy', label: '경로 복사', icon: 'copy' }, { id: 'cancel', label: '취소' }]);
  if (choice === 'ade' && inAde) await inAde();
  else if (choice === 'copy') copyText(path);
  else if (choice === 'files' || choice === 'browser' || choice === 'default' || choice?.startsWith('ide:')) {
    const ide = choice.startsWith('ide:') ? choice.slice(4) : choice;
    if (choice.startsWith('ide:')) rememberIde(ide);
    await openWith(ide);
  }
}
