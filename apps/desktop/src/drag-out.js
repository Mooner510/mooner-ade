// Dragging a file out of the app: a run's artifact (a zip to upload, a page to attach) is dragged from the scheduler's file list into a browser
// upload box, a mail window or the Finder. The page cannot start a native file drag by itself (a DOM drag only carries text), so it asks here and
// Electron's startDrag hands the real file to the system.
//
// Only the app's own main window may ask, and only for a file that is plainly the person's own: an absolute path that is already its real path
// (no link on the way), a regular file, inside the home folder and not behind a dot (.ssh, .env, .claude). The one exception is a file inside a Claude Code
// worktree (.claude/worktrees/<name>/), a checkout of the person's own project. Anything else is ignored without an answer, so the page learns nothing about a path.
import fs from 'node:fs';
import path from 'node:path';

const inside = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
// The two folders that lead into a worktree do not count; a dot at or below the worktree's own name, or anywhere else, still does.
const plain = (root, target) => path.relative(root, target).split(path.sep).join('/').replace(/(^|\/)\.claude\/worktrees\/(?=[^/]+\/)/g, '$1')
  .split('/').every(part => !part.startsWith('.'));

// The path to hand over, or null. `files` is the node:fs (a test passes a fake).
export function draggablePath(file, home, files = fs) {
  if (typeof file !== 'string' || !file || file.length > 4096 || file.includes('\0') || !path.isAbsolute(file) || path.normalize(file) !== file) return null;
  try {
    const root = files.realpathSync(home), real = files.realpathSync(file);
    if (real !== file || real === root || !inside(root, real) || !plain(root, real)) return null;
    return files.statSync(real).isFile() ? real : null;
  } catch { return null; }
}

export function setupDragOut({ ipcMain, nativeImage, iconPath, trusted, home, files = fs }) {
  let icon = null;
  // The little picture that follows the pointer: the app icon, small. Made on the first drag.
  const image = () => (icon ??= nativeImage.createFromPath(iconPath).resize({ width: 48, height: 48 }));
  ipcMain.on('ade:drag-out', (event, file) => {
    if (!trusted(event)) return;
    const real = draggablePath(file, home, files);
    if (!real) return;
    try { event.sender.startDrag({ file: real, icon: image() }); } catch { /* the drag ended or the system refused it: nothing to undo */ }
  });
}
