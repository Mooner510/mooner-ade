import { Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { colorize } from './Editor';
import { FileIcon } from './FileIcon';
import { fileHref, fileRef, type FileRef } from './file-ref';
import { Icon } from './Icon';
import { requestOpen } from './ide-open';
import { useFileExists } from './file-exists';
import { copyText } from './toast';
import { holdBack, INLINE, markdownImageSource, parse, stableSplit, TABLE_INLINE, tableSpans, type Node } from './markdown-parse';
import { COLOR_COPY_EVENT, swatchColor, type ColorCopyTarget } from './color-chip';
import { ChatUiContext, UiFrame } from './UiFrame';
import { UI_LANG } from './ui-frame-protocol';
import { NATIVE_LANG, parseUi } from './ui-spec';
import { UiSpecView } from './UiBlocks';
import { MermaidBlock } from './mermaid-block';
import { ChatMedia } from './ChatMedia';
import { ImageGallery } from './ImageGallery';
import { COMPARE_LANG, MEDIA_LANG, markdownMedia, parseChatCompare, parseChatMedia } from './chat-media';
import { ChatCompare } from './ChatCompare';
import { remoteClient } from './transport';
import { ExternalLink } from './ExternalLink';

// A small Markdown renderer for chat replies. It builds React elements (no HTML strings except Monaco's escaped syntax colouring), so model output cannot inject markup,
// and links go through the app's own "open external link?" dialog (ade:link).
// shortcut: no nested lists beyond two levels, no HTML; code is coloured by Monaco's tokenizer (CodeBlock). Add a library only if replies need more.

// A file or folder of the project: a click asks which editor to open it in.
function FileChip({ file }: { file: FileRef }) {
  const chat = useContext(ChatUiContext);
  const name = file.path.split('/').pop() || file.path;
  const suffix = file.line ? `:${file.line}${file.column ? `:${file.column}` : ''}` : file.folder ? '/' : '';
  const fullLabel = file.path + suffix;
  const open = (event?: { shiftKey: boolean; altKey: boolean }) => requestOpen({ ...file, chatId: chat?.chatId, ...(event && (event.shiftKey || event.altKey) && { menu: true }) });
  const label = chat?.fileChipLabel === 'name' ? name + suffix : fullLabel;
  // A span, not a button: a button is always an atomic box, so a long path jumped to its own line. A span flows and wraps with the text around it; <wbr> lets it wrap at the slashes.
  // A file that is not there (a path the AI guessed, or a file since deleted) shows a red ✕ for its icon; a click still opens the menu, which says it is unknown.
  const missing = useFileExists({ projectId: chat?.projectId, chatId: chat?.chatId, path: file.path }, Boolean(chat)) === false;
  return <span role="button" tabIndex={0} className="md-file" data-missing={missing || undefined} title={missing ? `${fullLabel}\n알 수 없는 파일` : `${fullLabel}\n클릭하여 열기`} aria-label={missing ? `${fullLabel} 알 수 없는 파일` : `${fullLabel} 열기`} onClick={open} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(event); } }}>{missing ? <span className="md-file-missing"><Icon name="x" size={13} /></span> : <FileIcon name={name} folder={file.folder} />}<span>{label.split('/').flatMap((part, i) => i ? ['/', <wbr key={i} />, part] : [part])}</span></span>;
}
function ColorChip({ label }: { label: string }) {
  const color = swatchColor(label);
  const swatch = useRef<HTMLSpanElement>(null);
  const chooseFormat = () => {
    const detail: ColorCopyTarget = { label, color: swatch.current ? getComputedStyle(swatch.current).backgroundColor : undefined };
    window.dispatchEvent(new CustomEvent(COLOR_COPY_EVENT, { detail }));
  };
  return <button type="button" className="md-color" aria-haspopup="dialog" title={color ? '색상 복사 형식 선택' : '색을 해석하지 못함 · 원문 복사'} onClick={chooseFormat}>
    {color && <span className="md-color-swatch" aria-hidden="true"><span ref={swatch} style={{ backgroundColor: color }} /></span>}
    <span className="md-color-label">{label}</span>
  </button>;
}

function link(href: string, label: ReactNode, key: number) {
  // A report or a task of the orchestration board (ade:report/<id>, ade:task/<id>): the board opens it in place.
  const inner = /^ade:(report|task)\/([\w-]{4,64})$/.exec(href);
  if (inner) return <a key={key} href={href} onClick={event => { event.preventDefault(); window.dispatchEvent(new CustomEvent('ade:orch-open', { detail: { [inner[1]]: inner[2] } })); }}>{label}</a>;
  const file = /^https?:\/\//i.test(href) ? null : fileHref(href);
  if (file) return <FileChip key={key} file={file} />;
  if (!/^https?:\/\//i.test(href)) return <Fragment key={key}>{label}</Fragment>;
  return <ExternalLink key={key} href={href}>{label}</ExternalLink>;
}
export function inline(source: string, tableCell = false, assistantReply = false): ReactNode[] {
  const out: ReactNode[] = []; let last = 0, key = 0;
  for (const match of source.matchAll(tableCell ? TABLE_INLINE : INLINE)) {
    const [text] = match; if (match.index > last) out.push(source.slice(last, match.index));
    if (match.groups?.src) {
      const { alt, src } = match.groups;
      const media = assistantReply && markdownMedia(markdownImageSource(src), alt);
      out.push(media ? <ChatMedia key={`${key++}:${media.src}`} media={media} /> : alt || src);
    }
    else if (match[1]) out.push(<code key={key++}>{text.slice(1, -1)}</code>);
    else if (match[2] || match[3]) out.push(<strong key={key++}>{inline(text.slice(2, -2), tableCell, assistantReply)}</strong>);
    else if (match[4] || match[5]) out.push(<em key={key++}>{inline(text.slice(1, -1), tableCell, assistantReply)}</em>);
    else if (match[6]) { const split = text.indexOf(']('); out.push(link(text.slice(split + 2, -1), inline(text.slice(1, split)), key++)); }
    else if (match[8]) { const file = fileRef(text.slice(7, -2)); out.push(file ? <FileChip key={key++} file={file} /> : text); }
    else if (match[9]) out.push(<ColorChip key={key++} label={match[9]} />);
    else { const url = text.replace(/[.,;:!?]+$/, ''); out.push(link(url, url, key++)); if (url.length < text.length) out.push(text.slice(url.length)); }
    last = match.index + text.length;
  }
  if (last < source.length) out.push(source.slice(last));
  return out;
}

// Syntax colours arrive a moment after the text (Monaco loads lazily, and a streaming block is coloured once it pauses). Until then the
// part already coloured stays coloured and only the newer tail is plain, so a growing block never flickers back to monochrome.
function useColored(code: string, hint?: string) {
  const [done, setDone] = useState<{ code: string; html: string } | null>(null);
  useEffect(() => {
    // A phone draws code monochrome: colouring would load the whole Monaco editor (3 MB) over its link for every chat that shows code.
    if (!hint || remoteClient === 'phone') return;
    let live = true;
    const timer = setTimeout(() => { void colorize(code, hint).then(html => { if (live && html) setDone({ code, html: html.replace(/(<br\/>)+$/, '') }); }, () => {}); }, 120);
    return () => { live = false; clearTimeout(timer); };
  }, [code, hint]);
  return done && code.startsWith(done.code) ? done : null;
}
// lang is the header label; syntax (default: lang) picks the colours, so a header like "src/a.ts · 새 파일 · 7줄" can still colour as TypeScript.
export function CodeBlock({ code, lang, syntax }: { code: string; lang?: string; syntax?: string }) {
  const colored = useColored(code, syntax ?? lang);
  return <div className="md-code"><header><span>{lang || 'text'}</span><button type="button" aria-label="코드 복사" onClick={() => copyText(code)}><Icon name="copy" size={13} />복사</button></header>
    <pre><code>{colored ? <><span dangerouslySetInnerHTML={{ __html: colored.html }} />{code.slice(colored.code.length)}</> : code}</code></pre></div>;
}

// A ```ui fence (JSON drawn natively, see ui-spec.ts) or an ```ade-ui fence (HTML/JS in a sandboxed iframe): the UI once the fence is closed (half-written code must not run),
// a placeholder while it streams, a plain code block when the feature is off or the JSON is unusable.
function UiBlock({ code, lang, open, live }: { code: string; lang: string; open?: boolean; live: boolean }) {
  const ui = useContext(ChatUiContext);
  if (!ui?.enabled || (open && !live)) return <CodeBlock code={code} lang={lang} />;
  if (open) return <div className="ade-ui-pending"><Icon name="code" size={14} />인터랙티브 UI 생성 중…</div>;
  if (lang === UI_LANG) return <UiFrame chatId={ui.sendTo ?? ui.chatId} html={code} />;
  const specs = parseUi(code);
  return specs ? specs.length ? <UiSpecView chatId={ui.sendTo ?? ui.chatId} specs={specs} /> : null : <CodeBlock code={code} lang={lang} />;
}

// Text with its line breaks: each line through `inline`, joined by <br>.
const lines = (text: string) => text.split('\n').flatMap((line, index) => index ? [<br key={`br${index}`} />, <Fragment key={`l${index}`}>{inline(line)}</Fragment>] : [<Fragment key="l0">{inline(line)}</Fragment>]);

function MarkdownTable({ head, rows, assistantReply }: Extract<Node, { t: 'table' }> & { assistantReply: boolean }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);
  const spans = useMemo(() => tableSpans(rows, head.length), [rows, head.length]);
  // Columns that hold sentences (a few words, long enough to wrap) get a floor width so a long path or URL elsewhere in the row cannot squeeze them to one syllable per line.
  const prose = useMemo(() => head.map((title, c) => [title, ...rows.map(row => row[c] ?? '')].some(cell => cell.length > 28 && /\S\s+\S/.test(cell))), [head, rows]);

  useEffect(() => {
    const scroll = scrollRef.current!;
    const sync = () => {
      setLeft(scroll.scrollLeft > 0);
      setRight(Math.ceil(scroll.scrollLeft) < scroll.scrollWidth - scroll.clientWidth);
    };
    const observer = new ResizeObserver(sync);
    observer.observe(scroll);
    observer.observe(scroll.firstElementChild!);
    scroll.addEventListener('scroll', sync, { passive: true });
    sync();
    return () => {
      observer.disconnect();
      scroll.removeEventListener('scroll', sync);
    };
  }, []);

  return <div className={`md-table${head.length >= 5 ? ' wide' : ''}`} data-scroll-left={left || undefined} data-scroll-right={right || undefined}>
    <div className="md-table-scroll" ref={scrollRef}>
      <table><thead><tr>{head.map((cell, i) => <th key={i} data-prose={prose[i] || undefined}>{inline(cell, true, assistantReply)}</th>)}</tr></thead>
        <tbody>{rows.map((row, r) => <tr key={r}>{head.map((_, c) => {
          const span = spans[r][c];
          if (!span) return null;
          // A merged cell that reaches the last row would draw the table's bottom border inside the frame; `last:` rows drop theirs, so it must too.
          return <td key={c} rowSpan={span > 1 ? span : undefined} data-prose={prose[c] || undefined} data-merge-end={span > 1 && r + span >= rows.length ? '' : undefined}>{inline(row[c] ?? '', true, assistantReply)}</td>;
        })}</tr>)}</tbody></table>
    </div>
  </div>;
}

function renderNode(node: Node, key: string, live: boolean, assistantReply: boolean) {
  switch (node.t) {
    case 'h': { const Tag = `h${Math.min(6, node.level + 2)}` as 'h3'; return <Tag key={key}>{inline(node.text)}</Tag>; }
    case 'code':
      if (assistantReply && node.lang === MEDIA_LANG) {
        if (node.open && live) return <div key={key} className="ade-ui-pending">미디어 준비 중…</div>;
        const spec = !node.open && parseChatMedia(node.code);
        if (spec) return <ChatMedia key={`${key}:${spec.type}:${spec.src}`} media={spec} />;
      }
      if (assistantReply && node.lang === COMPARE_LANG) {
        if (node.open && live) return <div key={key} className="ade-ui-pending">비교 준비 중…</div>;
        const compare = !node.open && parseChatCompare(node.code);
        if (compare) return <ChatCompare key={`${key}:${compare.before.src}:${compare.after.src}`} compare={compare} />;
      }
      if (assistantReply && (node.lang === UI_LANG || node.lang === NATIVE_LANG)) return <UiBlock key={key} code={node.code} lang={node.lang} open={node.open} live={live} />;
      if (node.lang.toLowerCase() === 'mermaid') return node.open ? <CodeBlock key={key} code={node.code} lang="mermaid" /> : <MermaidBlock key={key} code={node.code} />;
      return <CodeBlock key={key} code={node.code} lang={node.lang} />;
    case 'img': {
      const spec = assistantReply && markdownMedia(node.src, node.alt);
      return spec ? <ChatMedia key={`${key}:${spec.type}:${spec.src}`} media={spec} /> : <p key={key}>{node.alt || node.src}</p>;
    }
    case 'quote': return <blockquote key={key}>{lines(node.text)}</blockquote>;
    case 'hr': return <hr key={key} />;
    case 'list': {
      const Tag = node.ordered ? 'ol' : 'ul';
      return <Tag key={key}>{node.items.map((item, i) => <li key={i} value={item.num} style={{ listStyleType: item.task ? 'none' : item.num === undefined ? 'disc' : 'decimal' }} className={[item.depth ? 'nested' : '', item.task ? 'task' : ''].filter(Boolean).join(' ')}>
        {item.task && <span className="md-task" role="checkbox" aria-checked={item.task === 'done'} aria-readonly="true" data-done={item.task === 'done' || undefined} />}{inline(item.text)}{item.blocks?.map((block, b) => renderNode(block, `${key}-${i}-${b}`, live, assistantReply))}</li>)}</Tag>;
    }
    case 'table': return <MarkdownTable key={key} {...node} assistantReply={assistantReply} />;
    default: return <p key={key}>{lines(node.text)}</p>;
  }
}
// Parsed nodes without a wrapper, memoized by text: the finished part of a streaming reply is parsed once, not on every revealed character.
const Nodes = memo(function Nodes({ text, prefix, live = false, assistantReply = false }: { text: string; prefix: string; live?: boolean; assistantReply?: boolean }) { return <>{parse(text).map((node, index) => renderNode(node, `${prefix}${index}`, live, assistantReply))}</>; });

// Only assistant reply text opts in to chat UI fences, media fences and Markdown images. Other chat content shares the same context for file chips.
export const Markdown = memo(function Markdown({ text, assistantReply }: { text: string; assistantReply?: boolean }) {
  const nodes = <Nodes text={text} prefix="n" assistantReply={assistantReply} />;
  return <div className="md">{assistantReply ? <ImageGallery>{nodes}</ImageGallery> : nodes}</div>;
});

// A reply that is (or was) streaming: the stable head is parsed once per paragraph, only the tail on every step.
// ponytail: reparse replies with stateful blocks so moving the head/tail split does not remount a form or reset a playing video.
export function LiveMarkdown({ text, live, assistantReply }: { text: string; live: boolean; assistantReply?: boolean }) {
  const [head, tail] = assistantReply && HAS_STATEFUL_BLOCK.test(text) ? ['', text] : stableSplit(text);
  const nodes = <>{head && <Nodes text={head} prefix="h" assistantReply={assistantReply} />}<Nodes text={live ? holdBack(tail) : tail} prefix="t" live={live} assistantReply={assistantReply} /></>;
  return <div className="md">{assistantReply ? <ImageGallery>{nodes}</ImageGallery> : nodes}</div>;
}
const HAS_STATEFUL_BLOCK = new RegExp(`^\\s*(\`{3,}|~{3,})\\s*(${UI_LANG}|${NATIVE_LANG}|${MEDIA_LANG}|${COMPARE_LANG})\\b`, 'm');
