// The parts of Monaco that code-colors.ts uses without the editor; the package types only its public API.
declare module 'monaco-editor/grammars' { export const found: import('./code-language').Language[]; export const loaders: Map<string, () => Promise<object>>; }
declare module 'monaco-editor/esm/vs/basic-languages/monaco.contribution.js?grammar';
declare module 'monaco-editor/esm/vs/editor/standalone/common/themes.js?grammar' { type Theme = { rules: object[] }; export const vs: Theme, vs_dark: Theme; }
declare module 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js' { export function compile(id: string, language: object): object; }
declare module 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js' { export const MonarchTokenizer: new (...args: any[]) => any; }
declare module 'monaco-editor/esm/vs/editor/common/languages/supports/tokenization.js' { export const TokenTheme: { createFromRawTokenTheme(rules: object[], colors: string[]): { match(language: number, token: string): number; getColorMap(): string[] } }; }
