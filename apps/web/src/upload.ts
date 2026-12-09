import { hello } from './transport';

type Call = <T = any>(action: string, input?: object) => Promise<T>;
const desktopPath = () => (window as unknown as { adeDesktop?: { pathForFile?(file: File): string } }).adeDesktop?.pathForFile;

const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => { const url = String(reader.result); resolve(url.slice(url.indexOf(',') + 1)); };
  reader.onerror = () => reject(reader.error); reader.readAsDataURL(file);
});

// A dropped or picked desktop file may already have a path. Browser files, files on another PC, and files made from clipboard text
// have no usable path on the agent's machine. The ADE server keeps a copy of those bytes and returns its path.
export async function filePaths(files: File[], call: Call): Promise<string[]> {
  const pathForFile = desktopPath();
  return Promise.all(files.map(async file => {
    const local = pathForFile?.(file);
    if (local) return local;
    const { path } = await call<{ path: string }>('files/upload', { name: file.name, data: await base64(file) });
    if (!path) throw new Error('첨부 파일의 경로를 받지 못했습니다.');
    return path;
  }));
}

// Whether the shell that receives a typed path is Windows: the PC the terminals run on (another PC's, in a remote window).
export const shellIsWindows = () => hello?.host?.platform ? hello.host.platform === 'win32' : /Windows/.test(navigator.userAgent);
export const quoteShellPath = (path: string) => shellIsWindows() ? (/[\s&()^%!,;=]/.test(path) ? `"${path}"` : path) : path.replace(/[\s'"\\$`!&|;()<>*?[\]{}#~^]/g, '\\$&');
