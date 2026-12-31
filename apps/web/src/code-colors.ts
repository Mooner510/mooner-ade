// The chat's code colours on a remote device: Monaco's tokenizer, languages and colours without its editor. About 30 KB once (the app keeps it) and a few KB per
// language, instead of the editor's megabytes, so a phone on mobile data gets the same colours as the PC (docs/REMOTE_UI.md, "코드 색칠").
import 'monaco-editor/esm/vs/basic-languages/monaco.contribution.js?grammar';
import { found, loaders } from 'monaco-editor/grammars';
import { vs, vs_dark } from 'monaco-editor/esm/vs/editor/standalone/common/themes.js?grammar';
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js';
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js';
import { TokenTheme } from 'monaco-editor/esm/vs/editor/common/languages/supports/tokenization.js';
import { languageOf, type Language } from './code-language.ts';

// Monaco reads JSON with its language service; this gives the same token names.
const JSON_LANGUAGE = { tokenPostfix: '.json', defaultToken: '', tokenizer: { root: [
  [/\/\/.*$/, 'comment.line'], [/\/\*/, 'comment.block', '@comment'], [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'string.key'], [/"(?:[^"\\]|\\.)*"?/, 'string.value'],
  [/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/, 'number'], [/\b(?:true|false|null)\b/, 'keyword'], [/[{}]/, 'delimiter.bracket'], [/[[\]]/, 'delimiter.array'], [/:/, 'delimiter.colon'], [/,/, 'delimiter.comma']
], comment: [[/\*\//, 'comment.block', '@pop'], [/[^*]+|\*/, 'comment.block']] } };
const languages: Language[] = [...found, { id: 'json', aliases: ['JSON', 'json'], extensions: ['.json', '.bowerrc', '.jshintrc', '.jscsrc', '.eslintrc', '.babelrc', '.har'], mimetypes: ['application/json'] }];
loaders.set('json', async () => JSON_LANGUAGE);

const configuration = { getValue: () => 20_000, onDidChangeConfiguration: () => ({ dispose() {} }) };
const wanted = new Set<string>(); // languages another one holds inside (a page's script, a Markdown fence), loaded on the next round
const byName = (name: string) => { const id = languageOf(languages, name) ?? languages.find(lang => lang.mimetypes?.includes(name))?.id; if (id && !tokenizers.has(id)) wanted.add(id); return id; };
const service = { getLanguageIdByLanguageName: byName, getLanguageIdByMimeType: byName, isRegisteredLanguageId: () => false };
const tokenizers = new Map<string, any>(), loading = new Map<string, Promise<void>>();
const load = (id: string) => {
  let ready = loading.get(id);
  if (!ready) {
    ready = loaders.get(id)!().then(language => { tokenizers.set(id, new MonarchTokenizer(service, null, id, compile(id, language), configuration)); });
    loading.set(id, ready);
    ready.catch(() => loading.delete(id)); // the link dropped: the next block asks again
  }
  return ready;
};

type Token = { from: number; type: string };
// What the tokenizer reports to, line by line. A language inside another one goes on with its own tokenizer and state.
const collector = (tokens: Token[]) => ({
  enterLanguage() {},
  emit(from: number, type: string) { tokens.push({ from, type }); },
  nestedLanguageTokenize(line: string, hasEOL: boolean, nested: { languageId: string; state: any }, offset: number) {
    const own = tokenizers.get(nested.languageId);
    if (!own) { tokens.push({ from: offset, type: '' }); return nested.state; }
    const inner: Token[] = [], state = own._tokenize(line, hasEOL, nested.state?.stack ? nested.state : own.getInitialState(), collector(inner));
    tokens.push(...inner.map(token => ({ from: token.from + offset, type: token.type })));
    return state;
  }
});

const themes = [vs, vs_dark].map(theme => TokenTheme.createFromRawTokenTheme(theme.rules, []));
const styles = new Map<string, string>();
// Both themes' colours of a token: the stylesheet picks one, so a theme change needs no new colouring. A token of the plain colour has none.
function styleOf(type: string) {
  let style = styles.get(type);
  if (style === undefined) {
    const [light, dark] = themes.map(theme => { const meta = theme.match(0, type), color = (meta >>> 15) & 0x1ff; return { color: color > 1 ? String(theme.getColorMap()[color]) : '', font: (meta >>> 11) & 15 }; });
    style = [light.color && `--light:${light.color}`, dark.color && `--dark:${dark.color}`, dark.font & 1 && 'font-style:italic', dark.font & 2 && 'font-weight:bold'].filter(Boolean).join(';');
    styles.set(type, style);
  }
  return style;
}
const escape = (text: string) => text.replace(/[&<>]/g, char => char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;');

function paint(code: string, id: string) {
  const tokenizer = tokenizers.get(id);
  let state = tokenizer.getInitialState();
  return code.split(/\r\n|\r|\n/).map(line => {
    const tokens: Token[] = [];
    if (line.length < 20_000) state = tokenizer._tokenize(line, true, state, collector(tokens));
    let html = '', at = 0, style = '';
    const add = (to: number) => { if (to > at) { const text = escape(line.slice(at, to)); html += style ? `<span class="code-token" style="${style}">${text}</span>` : text; at = to; } };
    for (const token of tokens) { const next = styleOf(token.type); if (next !== style) { add(token.from); style = next; } }
    add(line.length);
    return html;
  }).join('\n');
}

/** The code as escaped HTML with its colours, or null for a language nobody knows. */
export async function colorizeCode(code: string, hint: string): Promise<string | null> {
  const id = languageOf(languages, hint);
  if (!id) return null;
  await load(id);
  for (;;) {
    wanted.clear();
    const html = paint(code, id), missing = [...wanted];
    if (!missing.length) return html;
    await Promise.all(missing.map(load));
  }
}
