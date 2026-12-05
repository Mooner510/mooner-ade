import path from 'node:path';

// `app.isPackaged` is false whenever the executable is named electron/Electron, which is what the macOS bundle's is, so it cannot tell
// an installed app from a dev one. The runtime/ folder (resources/runtime, beside resources/app) exists only in packaged builds; a dev
// launcher has none and uses the system Node. `dir` is a folder two levels under the app root (apps/desktop/src).
export const bundledNodePath = (dir, platform = process.platform) => path.resolve(dir, '../../../../runtime', platform === 'win32' ? 'node.exe' : 'node');

// True for an installed app (Windows portable, macOS .app), false for a source checkout. Developer-only switches (a stand-in update server,
// auto-answered prompts) must stay off whenever this is true, whatever the environment says.
export const isInstalledBuild = ({ isPackaged = false, dir, exists, platform = process.platform }) => Boolean(isPackaged) || exists(bundledNodePath(dir, platform));
