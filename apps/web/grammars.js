import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

// `monaco-editor/esm/…?grammar`: Monaco's own language definitions without its editor (src/code-colors.ts). They import the editor's API only to register
// themselves and for a few constants, which would bring all of it along; here they get a small stand-in that keeps what they register.
const QUERY = '?grammar', STUB = '\0monaco-grammar-api';
const root = path.join(path.dirname(createRequire(import.meta.url).resolve('monaco-editor/package.json')), 'esm').split(path.sep).join('/');
const STUB_CODE = `export const found = [], loaders = new Map();
export const languages = { IndentAction: { None: 0, Indent: 1, IndentOutdent: 2, Outdent: 3 }, register: item => found.push(item),
  registerTokensProviderFactory: (id, factory) => loaders.set(id, factory.create), onLanguageEncountered() {}, setLanguageConfiguration() {} };
export const editorBackground = 'background', editorForeground = 'foreground', editorInactiveSelection = 'inactive', editorSelectionHighlight = 'highlight', editorActiveIndentGuide1 = 'active', editorIndentGuide1 = 'guide';`;

export default () => ({
  name: 'monaco-grammars', enforce: 'pre',
  resolveId(id, importer) {
    if (id === 'monaco-editor/grammars') return STUB;
    if (id.startsWith('monaco-editor/esm/') && id.endsWith(QUERY)) return `${root}/${id.slice('monaco-editor/esm/'.length)}`;
    if (!importer?.endsWith(QUERY) || !id.startsWith('.')) return;
    return /\/(?:editor\.api|colorRegistry|editorColorRegistry)\.js$/.test(id) ? STUB : path.posix.join(path.posix.dirname(importer), id) + QUERY;
  },
  load(id) {
    if (id === STUB) return STUB_CODE;
    if (id.endsWith(QUERY)) return readFile(id.slice(0, -QUERY.length), 'utf8');
  }
});
