// The parts of what the user reads (a question, a thing to do, a result, a report) that are not the one-line title: a summary line, links that open in place,
// a few numbers, and pictures of a report. Every card is a title that fits one line, with the rest behind a press, so the tools that write one take these as
// fields of their own and refuse a title or a summary that has grown into a paragraph (the prompt says so too, but only a limit holds).
// Pure checks: nothing here reads the ledger. A link to a report or a task is an id; the screen shows no chip for one that is gone.
import { fault } from '../files.js';

export const RICH = { title: 80, summary: 140, result: 200, label: 40, links: 6, facts: 6, evidence: 6, steps: 6, then: 6, note: 600, detail: 600, command: 200, points: 4, point: 160 };
const TONES = ['ok', 'warn', 'err', 'info'], ID = /^[\w-]{4,64}$/;

// A one-line text: refused when it is longer than `max`, with what to do about it.
export function line(value, name, max, rest = 'detail') {
  if (typeof value !== 'string' || !value.trim()) throw fault('INVALID_INPUT', `"${name}" must be text of 1 to ${max} characters.`);
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length > max) throw fault('INVALID_INPUT', `"${name}" is a one-line label of up to ${max} characters and yours has ${text.length}. Write it as a short noun phrase of what it is about and put the rest in ${rest}.`);
  return text;
}
export const optionalLine = (value, name, max, rest) => value === undefined || value === null || value === '' ? undefined : line(value, name, max, rest);

// links: [{ label, url (https) | report (a report id) | task (a task id) }]: chips that open the thing in place.
export function links(value, name = 'links') {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > RICH.links) throw fault('INVALID_INPUT', `"${name}" must list up to ${RICH.links} links, each { label, url } or { label, report } or { label, task }.`);
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw fault('INVALID_INPUT', `Each of "${name}" is { label, url } or { label, report } or { label, task }.`);
    const label = line(item.label, `${name}.label`, RICH.label, 'the report');
    const targets = ['url', 'report', 'task'].filter(key => item[key] !== undefined);
    if (targets.length !== 1) throw fault('INVALID_INPUT', `A link names exactly one of "url", "report" and "task".`);
    if (targets[0] === 'url') {
      let url = null;
      try { url = new URL(String(item.url)); } catch { /* refused below */ }
      if (!url || url.protocol !== 'https:' || url.username || url.password || item.url.length > 2000) throw fault('INVALID_INPUT', 'A link "url" must be an https address (an id of a report or a task goes in "report" or "task").');
      return { label, url: url.href };
    }
    const id = String(item[targets[0]]);
    if (!ID.test(id)) throw fault('INVALID_INPUT', `A link "${targets[0]}" is an id (the one report_block or overview gave you).`);
    return { label, [targets[0]]: id };
  });
}

// facts: [{ label, value, sub?, tone? }]: the few numbers that decide it, shown as tiles.
export function facts(value, name = 'facts') {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > RICH.facts) throw fault('INVALID_INPUT', `"${name}" must list up to ${RICH.facts} numbers, each { label, value, sub?, tone? }.`);
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw fault('INVALID_INPUT', `Each of "${name}" is { label, value, sub?, tone? }.`);
    if (item.tone !== undefined && !TONES.includes(item.tone)) throw fault('INVALID_INPUT', `"tone" must be one of ${TONES.join(', ')}.`);
    const sub = optionalLine(item.sub, `${name}.sub`, 40, 'detail');
    return { label: line(item.label, `${name}.label`, 24), value: line(typeof item.value === 'number' ? String(item.value) : item.value, `${name}.value`, 24), ...(sub && { sub }), ...(item.tone && { tone: item.tone }) };
  });
}

// evidence: { report, blocks: [numbers] }: blocks of a report (pictures, a diff, numbers) drawn inside the card, so nothing has to be looked up elsewhere.
export function evidence(value, name = 'evidence') {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.report !== 'string' || !ID.test(value.report)) throw fault('INVALID_INPUT', `"${name}" is { report (a report id), blocks (the numbers of its blocks, from 1) }.`);
  const blocks = Array.isArray(value.blocks) ? value.blocks : [];
  if (!blocks.length || blocks.length > RICH.evidence || blocks.some(number => !Number.isSafeInteger(number) || number < 1 || number > 40)) throw fault('INVALID_INPUT', `"${name}.blocks" lists 1 to ${RICH.evidence} block numbers of the report (the first block is 1).`);
  return { report: value.report, blocks: [...new Set(blocks)] };
}

// What a decision must hold for the user to decide from the card alone: the card is read without opening anything else. A question with choices that comes with
// no grounds at all (no summary, no detail, no numbers, no pictures) is refused, and so is a text that sends the user to a report instead of showing it: the link
// stays a help, the blocks that decide go into `evidence`. Returns the reason to refuse, or '' when the card is enough.
const POINTS = /보고서|리포트|\breport\b|아티팩트|artifact|스크린샷|screenshot|전·후 화면|before and after/i;
// Words for something the user has to see to choose (seen: "컨셉 3안 렌더와 웹 레퍼런스 21장을 보고 방향을 정해 주세요" on a card with no picture and no link,
// while the task's reports held 37 pictures). A decision whose text is about pictures, on a task whose reports hold some, shows them: `pictures` is that list
// (reports.js pictures: [{ report, title, blocks }]), and the refusal names the block numbers so the asker has nothing to look up.
const PICTURES = /그림|이미지|사진|영상|렌더|시안|목업|레퍼런스|캡처|녹화|\b(?:images?|pictures?|photos?|videos?|renders?|mock-?ups?|recordings?|references?)\b/i;
const listed = pictures => pictures.slice(0, 4).map(item => `report ${item.report} "${item.title}": blocks ${item.blocks.slice(0, 24).join(', ')}`).join('; ');
export function cardGap({ decision, summary, detail, facts, evidence, prose, reports, pictures }) {
  if (decision && !summary && !detail && !facts?.length && !evidence) return 'A question with choices must hold what decides it, or the user has to go and look: give "summary" (one line of what hangs on it) and "detail" (up to 600 characters, shown with it: what changed, what was checked and what was not, what each choice costs), or "facts" or "evidence".';
  if (reports > 0 && !evidence && POINTS.test(prose ?? '')) return 'Your text sends the user to a report. Show it instead: put the blocks that decide this into "evidence" { report, blocks } (the report_block numbers of the pictures, the diff or the numbers) and say in a sentence what they show. A link alone does not stand in for the content.';
  if (decision && !evidence && pictures?.length && PICTURES.test(prose ?? '')) return `Your text is about pictures the user has to see to choose, and the card shows none: the user decides from the card alone. Put the ones that decide into "evidence" { report, blocks } (up to ${RICH.evidence} blocks of one report; the rest stays a chip away). Pictures of this task: ${listed(pictures)}. A picture that is in no report yet goes into one first (a runner: report_block; an orchestrator: report_publish with "runner").`;
  return '';
}

// steps of a thing the user does: [{ text, command? }], and what follows once it is done.
export function doSteps(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > RICH.steps) throw fault('INVALID_INPUT', `"steps" must list up to ${RICH.steps} steps, each { text, command? }.`);
  return value.map(item => {
    const step = typeof item === 'string' ? { text: item } : item && typeof item === 'object' ? item : {};
    const command = step.command === undefined ? undefined : line(step.command, 'steps.command', RICH.command);
    return { text: line(step.text, 'steps.text', 120), ...(command && { command }) };
  });
}
export function thenList(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > RICH.then) throw fault('INVALID_INPUT', `"then" must list up to ${RICH.then} short phrases of what happens after.`);
  return value.map(item => line(item, 'then', RICH.label));
}
// What a finished result tells the user beside its summary (task_done, task_upsert): `check`, what the user should look at to accept it (each a short line
// saying what and where; [] when there is nothing for them to look at), and `unverified`, what the worker could not check or did not do. The result's card and
// its line show these, so the user knows without opening anything whether to clear it or look closer.
export function points(value, name) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > RICH.points) throw fault('INVALID_INPUT', `"${name}" must list up to ${RICH.points} short lines (or [] for none).`);
  return value.map(item => line(item, name, RICH.point, 'the report'));
}
// `outcome`: what is in place now that the work is done, one line ("로그인 화면이 새 폼을 씀 (PR #12)"), not what was done. It becomes a line of the
// topic's "## Done" (topics.js), so the work screen says what the work has come to. Without it the summary's first sentence stands in (doneLine).
export function outcome(args) {
  const check = points(args.check, 'check'), unverified = points(args.unverified, 'unverified'), shown = evidence(args.evidence), stands = optionalLine(args.outcome, 'outcome', RICH.result, 'the summary');
  return { ...(check && { check }), ...(unverified?.length && { unverified }), ...(shown && { evidence: shown }), ...(stands && { outcome: stands }) };
}
// The line a finished result adds to its topic's "## Done": its outcome, else the first sentence of its summary.
export function doneLine({ outcome: stands, summary }) {
  if (stands) return stands;
  const text = String(summary ?? '').replace(/\s+/g, ' ').trim(), end = text.search(/[.!?。](\s|$)/);
  const first = end < 0 ? text : text.slice(0, end + 1);
  return first.length > RICH.result ? `${first.slice(0, RICH.result - 1)}…` : first;
}
// What a closing result must hold: what to check (or [] for nothing), and when its summary sends the user to a report, the blocks that show it (cardGap).
export function resultGap({ check, summary, evidence: shown, reports }) {
  if (check === undefined) return 'A finished result must say what the user should check: give "check", a list of up to 4 short lines of what to look at and where (a screen, a pull request, a command and what it shows), or [] when there is nothing for them to look at. Put what you could not verify or did not do in "unverified", not in the summary.';
  return cardGap({ prose: summary, reports, evidence: shown });
}

export function note(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > RICH.note) throw fault('INVALID_INPUT', `"note" must be text of up to ${RICH.note} characters.`);
  return value.trim() || undefined;
}
