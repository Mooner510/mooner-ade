// Native chat UI blocks: a ```ui fence holding positional JSON arrays that the app draws itself (stats, charts, steps, forms). No model-written code runs, and with no key
// names repeated it is the cheapest thing for the model to write. Pure, so tests load it directly. Everything is model output: coerced and capped here, never trusted.
//   ["stats", [label, value, tone?, sub?], ...]            tone: ok|warn|err|info
//   ["chart", "line|bar|pie", title, [x labels], [name, v1, v2, ...], ...]
//   ["steps", [name, "done|active|todo", detail?], ...]
//   ["form"|"draft", title, submit, field, ...]           field: [type, key, label, ...]; the button fills the message box (it does not send)
//     text|number|area|date|check: [type, key, label, default?]   slider: [.., min, max, default?]   select|radio: [.., option, option, ...]
//     ["if", cond, field, ...]  shows its fields only while cond holds; cond: "key=value", "key!=value", "key" (checked / filled), "!key". Groups nest (3 deep).
//     A hidden field keeps its value (it is back when the group is) but is left out of the message.
// A fence holds one component or an array of them.
export const NATIVE_LANG = 'ui';
export type Cond = { k: string; op: 'on' | 'off' | 'eq' | 'ne'; v: string };
export type Field = { k: string; label: string; type: 'text' | 'number' | 'area' | 'select' | 'radio' | 'check' | 'slider' | 'date'; options: string[]; value: string; min: number; max: number; step: number; when?: Cond[] };
export type Spec =
  | { t: 'stats'; items: { label: string; value: string; sub: string; tone: string }[] }
  | { t: 'chart'; kind: 'line' | 'bar' | 'pie'; title: string; x: string[]; y: [string, number[]][] }
  | { t: 'steps'; items: [string, 'done' | 'active' | 'todo', string][] }
  | { t: 'form'; title: string; fields: Field[]; submit: string; fill: boolean };

const str = (v: unknown, max = 200) => typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '';
const list = (v: unknown, max: number): unknown[] => Array.isArray(v) ? v.slice(0, max) : [];
const num = (v: unknown, fallback = 0) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const pick = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => all.includes(v as T) ? v as T : fallback;
const FIELDS = ['text', 'number', 'area', 'select', 'radio', 'check', 'slider', 'date'] as const;

// Every form ends with this box. The button only fills the composer, so this is where the user adds anything the options missed.
const EXTRA: Field = { k: '__extra', label: '추가 지시 사항', type: 'area', options: [], value: '', min: 0, max: 100, step: 1 };
// Shown on the button. The model's submit string is ignored: it kept coming out as 확인/보내기, which reads like it sends.
export const FORM_BUTTON = '자동 입력';
// A model field that only repeats that box (추가 지시, 기타, notes) is dropped, so the free-text question is not asked twice.
const CATCHALL = /^(기타(\s*(사항|의견))?|메모|비고|other|notes?|comments?|extra|additional(\s+instructions?)?)$/i;
const catchall = (f: Field) => f.k === EXTRA.k || /추가\s*지시/.test(f.label) || CATCHALL.test(f.label.trim());

function field(raw: unknown): Field {
  const [kind, key, name, ...rest] = list(raw, 30), type = pick(kind, FIELDS, 'text'), label = str(name, 200) || str(key, 40), min = num(rest[0], 0);
  const options = type === 'select' || type === 'radio' ? rest.flat().slice(0, 20).map(opt => str(opt, 200)).filter(Boolean) : []; // options may come wrapped in one array: ["radio",k,label,[a,b]]
  const value = type === 'slider' ? str(rest[2]) || String(min) : type === 'check' ? String(rest[0] === true || rest[0] === 'true') : options[0] ?? str(rest[0], 500);
  return { k: str(key, 40) || label, label, type, options, value, min, max: Math.max(min, num(rest[1], 100)), step: 1 };
}

function cond(raw: unknown): Cond | null {
  const m = /^(!?)([^=!]+?)\s*(?:(!?)=\s*(.*))?$/.exec(str(raw, 300).trim());
  return !m || (m[1] && m[4] !== undefined) ? null : { k: m[2], op: m[4] === undefined ? (m[1] ? 'off' : 'on') : m[3] ? 'ne' : 'eq', v: m[4] ?? '' };
}

// Fields in order, each carrying the conditions of the "if" groups around it. A condition the model garbled is dropped (the fields then always show, the safe side).
function flatten(items: unknown[], when: Cond[] = [], depth = 0): Field[] {
  return items.flatMap(raw => {
    const [kind, c, ...inner] = list(raw, 30);
    if (kind !== 'if') return [{ ...field(raw), ...(when.length ? { when } : {}) }];
    const own = cond(c);
    return depth < 3 ? flatten(inner, own ? [...when, own] : when, depth + 1) : [];
  });
}

const holds = (c: Cond, v = '') => c.op === 'eq' ? v === c.v : c.op === 'ne' ? v !== c.v : (v !== '' && v !== 'false') === (c.op === 'on');
// The fields to draw now. A condition on a hidden field is false too, so a chain of answers hides in step. Values of hidden fields stay in `values`.
export function visibleFields(fields: Field[], values: Record<string, string>): Field[] {
  const by = new Map(fields.map(f => [f.k, f]));
  const shown = (f: Field, seen: string[]): boolean => (f.when ?? []).every(c => { const r = by.get(c.k); return !!r && !seen.includes(r.k) && shown(r, [...seen, r.k]) && holds(c, values[c.k]); });
  return fields.filter(f => shown(f, [f.k]));
}

function one(raw: unknown): Spec | null {
  const [t, ...r] = list(raw, 60);
  switch (t) {
    case 'stats': return { t, items: r.slice(0, 12).map(i => { const [label, value, a, b] = list(i, 4), tone = pick(a, ['ok', 'warn', 'err', 'info', ''], ''); return { label: str(label), value: str(value), tone, sub: str(tone ? b : a) }; }) };
    case 'chart': { const [kind, title, x, ...series] = r; return { t, kind: pick(kind, ['line', 'bar', 'pie'], 'bar'), title: str(title), x: list(x, 100).map(label => str(label, 40)), y: series.slice(0, 6).map(s => { const [name, ...values] = list(s, 101); return [str(name, 60), values.map(n => num(n))]; }) }; }
    case 'steps': return { t, items: r.slice(0, 30).map(i => { const [name, state, detail] = Array.isArray(i) ? i : [i]; return [str(name), pick(state, ['done', 'active', 'todo'], 'todo'), str(detail)]; }) };
    case 'form': case 'draft': { const [title, submit, ...fields] = r; const all = flatten(fields.slice(0, 12)).slice(0, 24).filter(f => f.label && !catchall(f) && !(f.options.length < 2 && (f.type === 'radio' || f.type === 'select'))), keys = new Set(all.map(f => f.k)); return { t: 'form', title: str(title), submit: str(submit, 40) || FORM_BUTTON, fill: true, fields: [...all.map(f => f.when ? { ...f, when: f.when.filter(c => keys.has(c.k)) } : f), EXTRA] }; }
    default: return null;
  }
}

// null when the fence is not valid JSON or holds no known component: the caller shows it as a plain code block.
// Brackets an agent got wrong are mended before giving up, so a question is not shown as raw JSON: a closer that does not match is dropped, one that
// closes the whole block before its end is taken as early (the rest belongs inside), and what is left open at the end is closed.
function mend(code: string): unknown {
  const stack: string[] = [];
  let out = '', quoted = false, escaped = false;
  const chars = [...code];
  chars.forEach((ch, i) => {
    if (quoted) { out += ch; if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') quoted = false; return; }
    if (ch === '"') quoted = true;
    else if (ch === '[' || ch === '{') stack.push(ch === '[' ? ']' : '}');
    else if (ch === ']' || ch === '}') {
      if (stack.at(-1) !== ch) return;
      if (stack.length === 1 && chars.slice(i + 1).join('').trim()) return;
      stack.pop();
    }
    out += ch;
  });
  if (quoted) throw new SyntaxError('unclosed string');
  return JSON.parse(out + stack.reverse().join(''));
}
const FIELD_KINDS: readonly unknown[] = [...FIELDS, 'if'];
// A field written after its form was closed (["form",...],["radio",...]) goes back into that form.
function regroup(items: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (Array.isArray(item) && FIELD_KINDS.includes(item[0]) && Array.isArray(last) && (last[0] === 'form' || last[0] === 'draft')) out[out.length - 1] = [...last, item];
    else out.push(item);
  }
  return out;
}

export function parseUi(code: string): Spec[] | null {
  let json: unknown;
  try { json = JSON.parse(code); } catch { try { json = mend(code); } catch { return null; } }
  const specs = (Array.isArray(json) && typeof json[0] === 'string' ? [json] : regroup(list(json, 12)).slice(0, 8)).map(one).filter((spec): spec is Spec => spec !== null);
  // A form left with nothing to ask (only the app's own box) is not drawn: [] means valid but empty, so the caller shows nothing instead of the raw JSON.
  return specs.length ? specs.filter(spec => spec.t !== 'form' || spec.fields.some(f => f.k !== EXTRA.k)) : null;
}

// What a submitted form says to the agent: a normal user message.
export function formMessage(form: Extract<Spec, { t: 'form' }>, values: Record<string, string>) {
  const rows = visibleFields(form.fields, values)
    .filter(f => f.type === 'check' || (values[f.k] ?? '').trim()) // empty answers are left out
    .map(f => `- ${f.label}: ${f.type === 'check' ? (values[f.k] === 'true' ? 'yes' : 'no') : values[f.k]}`).join('\n');
  return (form.title ? `${form.title}\n` : '') + rows;
}

// Round axis steps (1, 2, 5 × 10ⁿ) covering lo..hi, about `count` of them, so the gridlines read as 0 · 2 · 4 · 6 · 8 rather than one odd maximum.
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (hi === lo) return [lo];
  const raw = (hi - lo) / count, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(k => k * mag).find(k => k >= raw) ?? 10 * mag;
  const ticks: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(+v.toPrecision(12));
  if (ticks[ticks.length - 1] < hi) ticks.push(+(ticks[ticks.length - 1] + step).toPrecision(12));
  return ticks;
}
