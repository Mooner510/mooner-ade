import { memo, useMemo, useState } from 'react';
import { delimiterFor, parseDelimited } from './csv-parse';
import { MermaidBlock } from './mermaid-block';
import { copyText } from './toast';

const empty = (text: string) => <div className="empty">{text}</div>;

// ---- JSON: a collapsible tree. A branch builds its children only while it is open, and a long list shows its first part, so a big file stays light. ----
const CHILDREN_SHOWN = 200;
type Json = unknown;
const kindOf = (value: Json) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

function JsonValue({ value }: { value: Json }) {
  const kind = kindOf(value);
  return <span className={`json-${kind}`}>{kind === 'string' ? JSON.stringify(value) : String(value)}</span>;
}

const JsonNode = memo(function JsonNode({ name, value, depth, level }: { name?: string; value: Json; depth: number; level: number }) {
  const branch = value !== null && typeof value === 'object';
  const [open, setOpen] = useState(depth < level);
  const label = name !== undefined && <span className="json-key">{name}<span className="json-colon">:</span> </span>;
  if (!branch) return <div className="json-row">{label}<JsonValue value={value} /></div>;
  const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item] as const) : Object.entries(value as object);
  const array = Array.isArray(value), brackets = array ? ['[', ']'] : ['{', '}'];
  return <div className="json-branch">
    <button type="button" className="json-row json-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="json-arrow" data-open={open || undefined} aria-hidden="true">▸</span>{label}
      <span className="json-brace">{brackets[0]}</span>
      {!open && <span className="json-hint">{entries.length ? `${entries.length}개` : ''}</span>}
      {!open && <span className="json-brace">{brackets[1]}</span>}
    </button>
    {open && <div className="json-children">
      {entries.slice(0, CHILDREN_SHOWN).map(([key, item]) => <JsonNode key={key} name={array ? undefined : key} value={item} depth={depth + 1} level={level} />)}
      {entries.length > CHILDREN_SHOWN && <div className="json-row json-hint">… {entries.length - CHILDREN_SHOWN}개 더 (코드 편집에서 볼 수 있어요)</div>}
      <div className="json-row json-brace">{brackets[1]}</div>
    </div>}
  </div>;
});

export function JsonPreview({ text }: { text: string }) {
  const [level, setLevel] = useState(2), [generation, setGeneration] = useState(0);
  const parsed = useMemo(() => { try { return { value: JSON.parse(text) as Json }; } catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; } }, [text]);
  if (!text.trim()) return empty('비어 있는 파일이에요.');
  if ('error' in parsed) return <div className="file-view-error" role="alert"><b>JSON 문법 오류</b><span>{parsed.error}</span><span className="muted">코드 편집으로 돌아가 고쳐 주세요. (주석이 있는 JSON은 트리로 볼 수 없어요)</span></div>;
  const apply = (next: number) => { setLevel(next); setGeneration(value => value + 1); };
  return <div className="file-view-scroll">
    <div className="file-view-bar">
      <button type="button" onClick={() => apply(Infinity)}>모두 펼치기</button>
      <button type="button" onClick={() => apply(1)}>모두 접기</button>
      <button type="button" onClick={() => copyText(JSON.stringify(parsed.value, null, 2))}>정리해서 복사</button>
    </div>
    <div className="json-tree" key={generation}><JsonNode value={parsed.value} depth={0} level={level} /></div>
  </div>;
}

// ---- CSV / TSV: a table with a sticky header row and line numbers ----
const ROWS_SHOWN = 1000;
export function CsvPreview({ text, path }: { text: string; path: string }) {
  const [header, setHeader] = useState(true);
  const table = useMemo(() => parseDelimited(text, delimiterFor(path, text), ROWS_SHOWN + 1), [text, path]);
  if (!table.rows.length) return empty('비어 있는 파일이에요.');
  const width = Math.max(...table.rows.map(row => row.length)), rows = table.rows.slice(0, ROWS_SHOWN), more = table.truncated || table.rows.length > ROWS_SHOWN;
  const columns = Array.from({ length: width }, (_, index) => index);
  const head = header ? rows[0] : null, body = header ? rows.slice(1) : rows;
  return <div className="file-view-scroll">
    <div className="file-view-bar">
      <label><input type="checkbox" checked={header} onChange={event => setHeader(event.target.checked)} /> 첫 줄을 제목으로</label>
      <span className="muted">{rows.length}행{more ? ` 이상 (처음 ${ROWS_SHOWN}행만 보여요)` : ''} × {width}열</span>
    </div>
    <table className="csv-table">
      {head && <thead><tr><th className="csv-line" />{columns.map(index => <th key={index}>{head[index] ?? ''}</th>)}</tr></thead>}
      <tbody>{body.map((row, line) => <tr key={line}><td className="csv-line">{line + (header ? 2 : 1)}</td>{columns.map(index => <td key={index}>{row[index] ?? ''}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

// ---- HTML: shown in a sandboxed frame without scripts, so a page cannot run or reach ADE. Files it points to by a relative path are not loaded. ----
export function HtmlPreview({ text }: { text: string }) {
  if (!text.trim()) return empty('비어 있는 파일이에요.');
  return <div className="html-preview">
    <iframe title="HTML 미리보기" sandbox="" referrerPolicy="no-referrer" srcDoc={text} />
    <div className="file-view-note">스크립트와 같은 폴더의 파일(그림, CSS)은 불러오지 않는 정적 미리보기예요.</div>
  </div>;
}

// ---- Mermaid ----
export function MermaidPreview({ text }: { text: string }) {
  if (!text.trim()) return empty('비어 있는 파일이에요.');
  return <div className="md-file-preview"><MermaidBlock code={text} /></div>;
}
