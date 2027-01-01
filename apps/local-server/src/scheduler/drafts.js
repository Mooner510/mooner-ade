// Drafts on an issue (docs/SCHEDULER.md "초안"): what an AI wrote for the person to send, kept as files the person edits.
//
//   <db folder>/drafts/<issueId>/<draftId>.md      the text now (the person's edits are saved here as they type)
//   <db folder>/drafts/<issueId>/<draftId>.v<n>.md  what the AI wrote, one file per version, never changed (리셋 goes back to one)
//
// What leaves ADE, and who may make it:
//   - mail: never sent by ADE. The draft also lives in Outlook's Drafts folder (the AI may put it there unasked) and the person's edits are copied
//     into it a few seconds after they stop typing, only inside <div id="ade-draft">, so a reply's quoted mail stays. A draft changed in Outlook
//     since is not overwritten: the person picks which one stays.
//   - teams, jira-comment, jira-issue: a person runs it (after a confirm in the window) and the server calls the MCP tool. An AI may run a Jira one
//     only on an issue whose person gave it leave (allowAi).
//   - anything else: copied by the person, who marks it sent.
import { DEVICE } from '../device-role.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';
import { DRAFT_CHANNELS } from './model.js';
import { substitute } from './template.js';
import { resultText } from './executor.js';

export const DRAFT_LIMITS = { drafts: 20, body: 100_000, versions: 30 };
export const OUTLOOK_SYNC_MS = 3000;
// How each channel is run: the MCP tool and which of its arguments takes the text (the rest come from the draft's target).
export const CHANNEL_TOOLS = {
  teams: { server: 'onestore', tool: 'teams_send_chat_message', bodyArg: 'content', need: ['chat_id'] },
  'jira-comment': { server: 'onestore', tool: 'jira_add_comment', bodyArg: 'comment', need: ['issue_key'] },
  'jira-issue': { server: 'onestore', tool: 'jira_create_issue', bodyArg: 'description', need: ['project_key', 'issue_type', 'summary'] }
};
const ID = /^[A-Za-z0-9-]{8,64}$/, TOOL_NAME = /^[A-Za-z0-9_.-]{1,80}$/;
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const bad = message => fault('INVALID_INPUT', message);
const line = (value, max) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const clip = (value, max) => String(value ?? '').slice(0, max);

// ---- the Outlook body: our part is the <div id="ade-draft"> ----
const escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const textToHtml = text => escapeHtml(String(text ?? '')).replace(/https?:\/\/[^\s<&]+/g, url => `<a href="${url}">${url}</a>`).replace(/\r?\n/g, '<br>');
export const htmlToText = html => String(html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
// Where our div is in a body: [start, end) of the whole element, or null. Nested divs are counted.
export function draftDiv(html) {
  const open = /<div\b[^>]*\bid\s*=\s*["']?(?:x_)?ade-draft["']?[^>]*>/i.exec(html);
  if (!open) return null;
  const tags = /<(\/?)div\b[^>]*>/gi;
  tags.lastIndex = open.index + open[0].length;
  let depth = 1, tag;
  while ((tag = tags.exec(html))) { depth += tag[1] ? -1 : 1; if (!depth) return { start: open.index, inner: open.index + open[0].length, innerEnd: tag.index, end: tag.index + tag[0].length }; }
  return null;
}
// The font the writer used (font-size, font-family) in the first styled tag of a body part, as one style value, or ''.
export function fontOf(html) {
  const value = [...String(html ?? '').matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map(match => match[1] ?? match[2]).find(item => /font-(?:size|family)\s*:/i.test(item));
  if (!value) return '';
  return value.replace(/&quot;|&#39;|&#34;/g, "'").split(';').map(item => item.trim()).filter(item => /^font-(?:size|family)\s*:/i.test(item)).join(';').replace(/["<>]/g, "'");
}
const ourDiv = (text, font) => `<div id="ade-draft"${font ? ` style="${font}"` : ''}>${textToHtml(text)}</div>`;
export function withDraft(html, text) {
  const found = draftDiv(html ?? '');
  // Our div keeps its own attributes (the writer's font taken in once) when its text changes.
  if (found) return html.slice(0, found.start) + html.slice(found.start, found.inner) + textToHtml(text) + '</div>' + html.slice(found.end);
  const part = ourDiv(text, '');
  const body = /<body\b[^>]*>/i.exec(html ?? '');
  return body ? html.slice(0, body.index + body[0].length) + part + html.slice(body.index + body[0].length) : part + (html ?? '');
}
export const draftText = html => { const found = draftDiv(html ?? ''); return found ? htmlToText(html.slice(found.inner, found.innerEnd)) : null; };
// Where a reply's quoted mail starts in an Outlook body (what Outlook and OWA put before it), or -1.
const QUOTE = /<div\b[^>]*\bid\s*=\s*["']?(?:x_)?(?:appendonsend|divRplyFwdMsg|mail-editor-reference-message-container)\b|<hr\b|<div\b[^>]*\bstyle\s*=\s*["'][^"']*border-top\s*:\s*solid/i;
const ownPart = html => { const text = String(html ?? ''), body = /<body\b[^>]*>/i.exec(text), start = body ? body.index + body[0].length : 0, rest = text.slice(start), quote = QUOTE.exec(rest), close = rest.search(/<\/body>/i); return { start, end: start + (quote ? quote.index : close >= 0 ? close : rest.length) }; };
// A draft made outside ADE (no div of ours yet): what its writer wrote above the quoted mail becomes our div, the quote stays.
export function adoptBody(html, text) { const source = String(html ?? ''), { start, end } = ownPart(source); return source.slice(0, start) + ourDiv(text, fontOf(source.slice(start, end))) + source.slice(end); }
export const ownText = html => { const source = String(html ?? ''), { start, end } = ownPart(source); return htmlToText(source.slice(start, end)); };
// The blanks a draft still waits on ({{빈칸:id}}), and the old [확인 필요: …] marks a person has to fill by hand.
export const blanksIn = text => [...new Set([...String(text ?? '').matchAll(/\{\{빈칸:([A-Za-z0-9_-]{1,40})\}\}/g)].map(match => match[1]))];
const marksOf = text => { const blanks = blanksIn(text), checks = (String(text ?? '').match(/\[확인 필요/g) ?? []).length; return { blanks: blanks.length ? blanks : undefined, checks: checks || undefined }; };
const setMarks = (draft, text) => { const marks = marksOf(text); if (marks.blanks) draft.blanks = marks.blanks; else delete draft.blanks; if (marks.checks) draft.checks = marks.checks; else delete draft.checks; };

// A target: which tool runs it and with what (JSON from an AI). Defaults by channel; the text goes to the tool's body argument.
export function cleanTarget(channel, input) {
  const value = typeof input === 'string' ? (input.trim() ? (() => { try { return JSON.parse(input); } catch { throw bad('대상(target)은 JSON이어야 합니다. 예: {"args": {"issue_key": "OPS-1"}}'); } })() : {}) : object(input);
  const base = CHANNEL_TOOLS[channel];
  const server = typeof value.server === 'string' && TOOL_NAME.test(value.server) ? value.server : base?.server;
  const tool = typeof value.tool === 'string' && TOOL_NAME.test(value.tool) ? value.tool : base?.tool;
  const bodyArg = typeof value.bodyArg === 'string' && TOOL_NAME.test(value.bodyArg) ? value.bodyArg : base?.bodyArg;
  const args = Object.fromEntries(Object.entries(object(value.args)).slice(0, 30).filter(([key]) => TOOL_NAME.test(key)));
  if (JSON.stringify(args).length > 20_000) throw bad('대상 인자가 너무 깁니다.');
  if (channel === 'mail') return { ...(typeof value.messageId === 'string' && value.messageId && { messageId: value.messageId.slice(0, 500) }), ...(typeof value.replyTo === 'string' && value.replyTo && { replyTo: value.replyTo.slice(0, 500) }) };
  if (!server || !tool || !bodyArg) return {};
  return { server, tool, bodyArg, args };
}
const missingArgs = (channel, target, draft) => (CHANNEL_TOOLS[channel]?.need ?? []).filter(key => !String(target.args?.[key] ?? '').trim() && !(key === 'summary' && (draft.title || draft.subject)));

export function createDrafts({ issues, callTool = null, now = Date.now, newId = randomUUID, setTimer = setTimeout, clearTimer = clearTimeout, syncMs = OUTLOOK_SYNC_MS }) {
  const folderOf = (dbId, issueId) => path.join(issues.folder(dbId), 'drafts', issueId);
  const fileOf = (dbId, issueId, draftId, version) => path.join(folderOf(dbId, issueId), `${draftId}${version ? `.v${version}` : ''}.md`);
  const write = async (target, text) => {
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const tmp = `${target}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, text, { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, target); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  };
  const readText = target => fs.readFile(target, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  const sending = new Set();
  const needDraft = (issue, draftId) => { const found = (issue.drafts ?? []).find(item => item.id === draftId); if (!found) throw fault('NOT_FOUND', '초안을 찾을 수 없습니다.', 404); return found; };
  const call = async (server, tool, args, graphResponse = false) => {
    if (!callTool) throw fault('CHAT_UNSUPPORTED', '도구를 부를 수 없습니다.', 409);
    const result = await callTool({ server, tool, args });
    const text = resultText(result);
    if (result?.isError) throw fault('TOOL_FAILED', clip(text || '도구가 오류를 돌려주었습니다.', 500), 502);
    if (!graphResponse) return text;
    // A message can include the entire reply chain. Never parse resultText's truncated log copy.
    const raw = result?.content?.find?.(part => part.type === 'text')?.text ?? text;
    let data = result?.structuredContent;
    if (!data) {
      try { data = JSON.parse(raw); }
      catch { throw fault('TOOL_FAILED', 'Outlook 응답을 읽을 수 없습니다. 재시도 전 임시 보관함을 확인하세요.', 502); }
    }
    const message = data?.data ?? data?.result ?? data;
    if (data?.error || message?.error) throw fault('TOOL_FAILED', line((data.error || message.error).message || 'Outlook 요청이 거절되었습니다.', 300), 502);
    if (!message || typeof message !== 'object' || (args.method === 'GET' && !message.body && !message.webLink)) throw fault('TOOL_FAILED', 'Outlook 메시지 형식을 확인할 수 없습니다.', 502);
    return message;
  };
  const graph = (method, endpoint, body) => call('onestore', 'msgraph_api', { method, endpoint, ...(body && { body }) }, true);
  // A draft that waits for an AI's status change: an issue a person moved and no AI acknowledged keeps its status.
  const settle = (issue, db, to, why) => {
    if (!to || issue.status === to || issue.statusConfirmation || db.statuses.find(item => item.id === issue.status)?.done || issue.moves.some(item => !item.acked)) return;
    issues.historyAdd(issue, { by: 'ade', kind: 'status', from: issue.status, to, why });
    issue.status = to;
  };

  // An AI's draft (a node, an agent's tool): a new version. The same draft is the one with this id, or the same channel and title. When the person
  // edited it since the AI's last version, the text stays theirs and the draft says a newer AI version is there.
  async function fromAi(dbId, issueId, input, { by }) {
    const value = object(input);
    if (!DRAFT_CHANNELS.includes(value.channel)) throw bad(`초안 종류는 ${DRAFT_CHANNELS.join(', ')} 중 하나입니다.`);
    const target = cleanTarget(value.channel, value.target);
    let body = clip(String(value.body ?? ''), DRAFT_LIMITS.body), adopted = null;
    // An Outlook draft made outside ADE (the AI used Graph itself, the person wrote one): its text is taken in when no body is given.
    if (value.channel === 'mail' && target.messageId && callTool) {
      adopted = await graph('GET', `/me/messages/${encodeURIComponent(target.messageId)}?$select=subject,body,toRecipients,webLink,isDraft,lastModifiedDateTime`).catch(() => null);
      if (adopted && adopted.isDraft === false) throw bad('이미 보낸 메일입니다. 임시 보관함의 초안만 이을 수 있습니다.');
      if (!body.trim() && adopted?.body?.content) body = clip(draftText(adopted.body.content) ?? ownText(adopted.body.content), DRAFT_LIMITS.body);
    }
    if (!body.trim()) throw bad('초안 내용을 입력하세요.');
    let outlookNeeded = null;
    const out = await issues.update(dbId, issueId, async (issue, db) => {
      issues.issueOnly?.(db, '초안');
      issue.drafts ??= [];
      const title = line(value.title, 200);
      let draft = typeof value.draft === 'string' && value.draft ? needDraft(issue, value.draft) : issue.drafts.find(item => item.channel === value.channel && item.title === title && !item.sent) ?? null;
      if (!draft) {
        if (issue.drafts.length >= DRAFT_LIMITS.drafts) throw fault('SCHED_LIMIT', `초안은 이슈 하나에 ${DRAFT_LIMITS.drafts}개까지입니다.`, 409);
        draft = { id: newId(), channel: value.channel, title, versions: [], createdAt: now() };
        issue.drafts.push(draft);
      }
      const to = value.to ?? (adopted?.toRecipients?.length ? adopted.toRecipients.map(item => item.emailAddress?.address).filter(Boolean).join(', ') : undefined), subject = value.subject ?? adopted?.subject;
      Object.assign(draft, {
        ...(to !== undefined && { to: line(to, 1000) }), ...(subject !== undefined && { subject: line(subject, 500) }),
        ...(Object.keys(target).length && { target: { ...draft.target, ...target } }), updatedAt: now()
      });
      if (adopted && !draft.outlook?.messageId) draft.outlook = { messageId: target.messageId, ...(adopted.webLink && { webLink: adopted.webLink }) };
      const version = (draft.versions.at(-1)?.n ?? 0) + 1;
      await write(fileOf(dbId, issueId, draft.id, version), body);
      draft.versions.push({ n: version, at: now(), by });
      for (const old of draft.versions.splice(0, Math.max(0, draft.versions.length - DRAFT_LIMITS.versions))) await fs.unlink(fileOf(dbId, issueId, draft.id, old.n)).catch(() => {});
      const edited = draft.editedAt && draft.editedAt > (draft.versions.at(-2)?.at ?? 0);
      if (edited) draft.aiNewer = version;
      else { await write(fileOf(dbId, issueId, draft.id), body); delete draft.aiNewer; delete draft.editedAt; setMarks(draft, body); }
      issues.historyAdd(issue, { by, kind: 'draft', draft: draft.id, text: `${draft.title || draft.channel} 초안 ${version}판` });
      settle(issue, db, db.askStatus, 'draft');
      if (draft.channel === 'mail' && !edited) outlookNeeded = draft.id;
      return { draft: { ...draft }, version, kept: Boolean(edited) };
    });
    if (outlookNeeded && callTool) await syncOutlook(dbId, issueId, outlookNeeded, { create: true }).catch(() => {});
    return out;
  }

  async function get(dbId, issueId, draftId, { version = null } = {}) {
    const issue = await issues.issue(dbId, issueId), draft = needDraft(issue, draftId);
    if (version !== null && !draft.versions.some(item => item.n === version)) throw fault('NOT_FOUND', '그 판은 없습니다.', 404);
    return { draft, body: await readText(fileOf(dbId, issueId, draftId, version)), ...(version === null && draft.versions.length && { original: await readText(fileOf(dbId, issueId, draftId, draft.versions.at(-1).n)) }) };
  }

  // The person's edit, saved as they type; the Outlook copy follows a few seconds after they stop.
  const timers = new Map();
  async function edit(dbId, issueId, draftId, body, fields) {
    const text = clip(String(body ?? ''), DRAFT_LIMITS.body);
    const out = await issues.update(dbId, issueId, async issue => {
      const draft = needDraft(issue, draftId);
      if (draft.sent || sending.has(draftId)) throw fault('CONFLICT', '이미 실행했거나 실행 중인 초안입니다.', 409);
      // Editable destinations only. A form must never replace the tool or its other arguments.
      if (fields && draft.channel === 'mail' && !draft.outlook?.messageId && !draft.target?.messageId && !draft.target?.replyTo) {
        draft.to = line(fields.to, 1000);
        draft.subject = line(fields.subject, 500);
      }
      const base = CHANNEL_TOOLS[draft.channel];
      if (fields && base) {
        draft.target ??= cleanTarget(draft.channel, {});
        draft.target.args ??= {};
        for (const key of base.need) if (typeof fields[key] === 'string') draft.target.args[key] = line(fields[key], 500);
      }
      await write(fileOf(dbId, issueId, draftId), text);
      const last = issue.history.at(-1);
      if (!(last?.kind === 'draft-edit' && last.draft === draftId && now() - last.at < 10 * 60_000)) issues.historyAdd(issue, { by: 'user', kind: 'draft-edit', draft: draftId, text: `${draft.title || draft.channel} 초안 고침` });
      draft.editedAt = now();
      setMarks(draft, text);
      return { saved: true, editedAt: draft.editedAt, target: draft.target, channel: draft.channel, outlook: Boolean(draft.outlook?.messageId) };
    }, { announceIt: false });
    if (out.channel === 'mail' && out.outlook && callTool) {
      const key = `${dbId}/${issueId}/${draftId}`;
      clearTimer(timers.get(key));
      const timer = setTimer(() => { timers.delete(key); return syncOutlook(dbId, issueId, draftId).catch(() => {}); }, syncMs);
      timer?.unref?.();
      timers.set(key, timer);
    }
    return { saved: true, editedAt: out.editedAt, ...(fields && { target: out.target }) };
  }
  // Back to what the AI wrote: its last version, or the one named.
  async function revert(dbId, issueId, draftId, version = null) {
    let mail = false;
    const out = await issues.update(dbId, issueId, async issue => {
      const draft = needDraft(issue, draftId), n = version ?? draft.aiNewer ?? draft.versions.at(-1)?.n;
      if (!n || !draft.versions.some(item => item.n === n)) throw fault('NOT_FOUND', '되돌릴 AI 원본이 없습니다.', 404);
      const text = await readText(fileOf(dbId, issueId, draftId, n));
      await write(fileOf(dbId, issueId, draftId), text);
      delete draft.editedAt; delete draft.aiNewer; setMarks(draft, text);
      issues.historyAdd(issue, { by: 'user', kind: 'draft-revert', draft: draftId, text: `${draft.title || draft.channel} 초안을 ${n}판으로 되돌림` });
      mail = draft.channel === 'mail' && Boolean(draft.outlook?.messageId);
      return { body: text, version: n };
    });
    if (mail && callTool) await syncOutlook(dbId, issueId, draftId).catch(() => {});
    return out;
  }

  // ---- Outlook ----
  // Copies the draft into its Outlook message (made first with `create` when there is none). An Outlook draft changed since our last copy is not
  // overwritten unless `force`: the draft gets `outlook.conflict` and the person picks.
  async function syncOutlook(dbId, issueId, draftId, { create = false, force = false } = {}) {
    const issue = await issues.issue(dbId, issueId), draft = needDraft(issue, draftId);
    if (draft.channel !== 'mail') throw bad('메일 초안만 Outlook에 넣습니다.');
    const text = await readText(fileOf(dbId, issueId, draftId));
    const save = change => issues.update(dbId, issueId, current => { const held = needDraft(current, draftId); held.outlook = { ...held.outlook, ...change }; return held.outlook; });
    try {
      let messageId = draft.outlook?.messageId ?? draft.target?.messageId;
      if (!messageId) {
        if (!create) return null;
        const made = draft.target?.replyTo
          ? await graph('POST', `/me/messages/${encodeURIComponent(draft.target.replyTo)}/createReply`, {})
          : await graph('POST', '/me/messages', { subject: draft.subject || draft.title || '', toRecipients: String(draft.to ?? '').split(/[,;]/).map(item => item.trim()).filter(item => /@/.test(item)).map(address => ({ emailAddress: { address } })), body: { contentType: 'HTML', content: '' } });
        if (!made.id) throw new Error('Outlook 임시 보관함에 초안을 만들지 못했습니다.');
        messageId = made.id;
        await save({ messageId, webLink: made.webLink, modifiedAt: made.lastModifiedDateTime });
      }
      const current = await graph('GET', `/me/messages/${encodeURIComponent(messageId)}?$select=body,lastModifiedDateTime,webLink,isDraft`);
      if (current.isDraft === false) return save({ sentInOutlook: now(), conflict: null, error: null });
      const known = (await issues.issue(dbId, issueId)).drafts.find(item => item.id === draftId).outlook?.modifiedAt;
      if (!force && known && current.lastModifiedDateTime && current.lastModifiedDateTime !== known && draftText(current.body?.content) !== text) {
        return save({ conflict: { at: now(), outlookText: clip(draftText(current.body?.content) ?? htmlToText(current.body?.content), DRAFT_LIMITS.body) } });
      }
      const html = current.body?.content ?? '', content = draftDiv(html) ? withDraft(html, text) : adoptBody(html, text);
      const patched = await graph('PATCH', `/me/messages/${encodeURIComponent(messageId)}`, { body: { contentType: 'HTML', content } });
      return save({ messageId, webLink: patched.webLink ?? current.webLink, modifiedAt: patched.lastModifiedDateTime ?? current.lastModifiedDateTime, syncedAt: now(), conflict: null, error: null });
    } catch (error) {
      await save({ error: clip(error.message, 300), errorAt: now() }).catch(() => {});
      throw error;
    }
  }
  // The person's pick after a conflict: keep ADE's text (write it over Outlook's) or take Outlook's into ADE.
  async function resolveOutlook(dbId, issueId, draftId, use) {
    if (use === 'ade') return syncOutlook(dbId, issueId, draftId, { force: true });
    if (use !== 'outlook') throw bad('use는 ade 또는 outlook입니다.');
    const issue = await issues.issue(dbId, issueId), draft = needDraft(issue, draftId);
    const current = await graph('GET', `/me/messages/${encodeURIComponent(draft.outlook?.messageId ?? '')}?$select=body,lastModifiedDateTime`);
    const text = draftText(current.body?.content) ?? htmlToText(current.body?.content);
    return issues.update(dbId, issueId, async held => {
      const found = needDraft(held, draftId);
      await write(fileOf(dbId, issueId, draftId), text);
      found.editedAt = now(); setMarks(found, text);
      found.outlook = { ...found.outlook, modifiedAt: current.lastModifiedDateTime, conflict: null, syncedAt: now() };
      return { body: text };
    });
  }

  // The person's answers to the AI's blanks: { blankId: text }. Every draft not sent yet gets them in place of {{빈칸:id}} (a new edit of the person, the
  // Outlook copy follows), and the result's blank keeps the answer.
  async function fill(dbId, issueId, answers) {
    const given = Object.entries(object(answers)).filter(([key, value]) => /^[A-Za-z0-9_-]{1,40}$/.test(key) && String(value ?? '').trim()).map(([key, value]) => [key, clip(String(value).trim(), 2000)]);
    if (!given.length) throw bad('채울 답을 하나 이상 넣으세요.');
    const mails = [];
    const out = await issues.update(dbId, issueId, async issue => {
      let changed = 0;
      for (const draft of (issue.drafts ?? []).filter(item => !item.sent)) {
        const text = await readText(fileOf(dbId, issueId, draft.id));
        let next = text;
        for (const [key, value] of given) next = next.replaceAll(`{{빈칸:${key}}}`, value);
        if (next === text) continue;
        await write(fileOf(dbId, issueId, draft.id), next);
        draft.editedAt = now(); draft.filledAt = now(); setMarks(draft, next); changed += 1;
        if (draft.channel === 'mail' && draft.outlook?.messageId) mails.push(draft.id);
      }
      if (issue.result?.blanks) issue.result.blanks = issue.result.blanks.map(item => { const hit = given.find(([key]) => key === item.id); return hit ? { ...item, answer: { text: hit[1], at: now() } } : item; });
      const named = given.map(([key, value]) => `${issue.result?.blanks?.find(item => item.id === key)?.question ?? key}: ${value}`);
      issues.historyAdd(issue, { by: 'user', kind: 'fill', text: named.join(' / ').slice(0, 1000) });
      return { drafts: changed };
    });
    if (callTool) for (const draftId of mails) await syncOutlook(dbId, issueId, draftId).catch(() => {});
    return out;
  }

  // ---- what leaves ADE ----
  // Runs a Teams or Jira draft with its tool. A person (after the window's confirm, `confirm: true`), or an AI on a Jira draft of an issue that gives it leave.
  async function exec(dbId, issueId, draftId, { by, confirm, reviewed }) {
    if (!confirm) throw bad('실행하려면 확인이 필요합니다(confirm: true).');
    const issue = await issues.issue(dbId, issueId), draft = needDraft(issue, draftId);
    if (draft.channel === 'mail') throw bad('메일은 ADE에서 보내지 않습니다. Outlook에서 직접 보내세요.');
    if (!isPerson(by) && !(draft.channel.startsWith('jira') && issue.allowAi)) throw fault('FORBIDDEN', '이 이슈는 AI가 직접 실행하도록 허락되지 않았습니다. 초안으로 두세요.', 403);
    if (draft.sent) throw fault('CONFLICT', '이미 실행한 초안입니다.', 409);
    const target = draft.target ?? {};
    if (!target.tool) throw bad('이 초안은 실행할 도구가 없습니다. 복사해서 보내고 "보냈음"을 누르세요.');
    const missing = missingArgs(draft.channel, target, draft);
    if (missing.length) throw bad(`실행에 필요한 값이 없습니다: ${missing.join(', ')}`);
    const body = await readText(fileOf(dbId, issueId, draftId));
    if (!body.trim()) throw bad('초안이 비어 있습니다.');
    if (reviewed && (body !== reviewed.body || JSON.stringify(target) !== JSON.stringify(reviewed.target))) {
      throw fault('CONFLICT', '확인한 뒤 초안이나 대상이 바뀌었습니다. 다시 열어 확인하세요.', 409);
    }
    const args = { ...target.args, [target.bodyArg]: body, ...(draft.channel === 'jira-issue' && !target.args.summary && { summary: draft.subject || draft.title }) };
    // One send of a draft at a time: a second press (another window, a double click) while the first is out would post it twice.
    if (sending.has(draftId)) throw fault('CONFLICT', '이 초안은 지금 보내는 중입니다. 끝날 때까지 기다리세요.', 409);
    sending.add(draftId);
    let result;
    try {
      await issues.update(dbId, issueId, held => { const found = needDraft(held, draftId); found.sending = now(); delete found.failed; return {}; });
      result = await call(target.server, target.tool, args);
    } catch (error) {
      // The draft keeps why it did not go, where the person pressed the button (and the next try clears it).
      await issues.update(dbId, issueId, held => {
        const found = (held.drafts ?? []).find(item => item.id === draftId); if (!found) return {};
        delete found.sending; found.failed = { at: now(), by, error: clip(error.message || String(error), 500) };
        issues.historyAdd(held, { by, kind: 'draft-exec-failed', draft: draftId, text: `${found.title || found.channel} 실행 실패: ${clip(error.message || String(error), 200)}` });
        return {};
      }).catch(() => {});
      throw error;
    } finally { sending.delete(draftId); }
    return issues.update(dbId, issueId, (held, db) => {
      const found = needDraft(held, draftId);
      delete found.sending; delete found.failed;
      found.sent = { at: now(), by, how: 'exec', result: clip(result, 500) };
      issues.historyAdd(held, { by, kind: 'draft-exec', draft: draftId, text: `${found.title || found.channel} 실행: ${clip(result, 200)}` });
      settle(held, db, db.sentStatus, 'sent');
      return { sent: found.sent, status: held.status };
    });
  }
  // The person sent it themselves (a mail from Outlook, a copied text).
  async function markSent(dbId, issueId, draftId) {
    return issues.update(dbId, issueId, (issue, db) => {
      const draft = needDraft(issue, draftId);
      draft.sent = { at: now(), by: 'user', how: 'manual' };
      issues.historyAdd(issue, { by: 'user', kind: 'draft-sent', draft: draftId, text: `${draft.title || draft.channel} 보냈음` });
      settle(issue, db, db.sentStatus, 'sent');
      return { sent: draft.sent, status: issue.status };
    });
  }
  async function remove(dbId, issueId, draftId, { by }) {
    return issues.update(dbId, issueId, async issue => {
      const draft = needDraft(issue, draftId);
      issue.drafts = issue.drafts.filter(item => item.id !== draftId);
      await fs.unlink(fileOf(dbId, issueId, draftId)).catch(() => {});
      for (const version of draft.versions) await fs.unlink(fileOf(dbId, issueId, draftId, version.n)).catch(() => {});
      issues.historyAdd(issue, { by, kind: 'draft-remove', text: `${draft.title || draft.channel} 초안 지움` });
      return { removed: draftId };
    });
  }

  // ---- the node and the requests ----
  const action = {
    async 'issue.draft'(node, { context, log, run }) {
      const issueId = substitute(node.issue ?? '${issue.id}', context).trim();
      if (!issueId || issueId.includes('${')) throw new Error('어느 이슈의 초안인지 모릅니다. 이슈로 시작한 실행이거나 이슈 id를 넣어야 합니다.');
      const out = await fromAi(node.db, issueId, {
        channel: node.channel, title: substitute(node.title ?? '', context), to: substitute(node.to ?? '', context), subject: substitute(node.subject ?? '', context),
        body: substitute(node.body, context), target: substitute(node.target ?? '', context)
      }, { by: `workflow:${run.workflowId}` });
      await log.write(`초안 ${out.version}판을 넣었습니다${out.kept ? '(사람이 고친 글은 그대로 둡니다)' : ''}.\n`);
      return { output: out.draft.id };
    }
  };
  // `access`: a plugin of API v6 acting on a DB it declared (routes.js): the person's side, named plugin:<id>; its drafts run only `confirmed` by
  // MoonerADE's own dialog, which showed what it sends (`reviewed`).
  const byOf = (plugin, access = null) => plugin === 'scheduler' ? 'agent' : plugin && plugin !== DEVICE ? access ? `plugin:${plugin}` : 'plugin' : 'user';
  const isPerson = by => by === 'user' || by.startsWith('plugin:');
  const person = (plugin, access = null) => { if (!isPerson(byOf(plugin, access))) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404); };
  const idOf = (value, name) => { if (typeof value !== 'string' || !ID.test(value)) throw bad(`${name} ID가 필요합니다.`); return value; };
  async function route(action, input = {}, plugin = null, access = null) {
    const by = byOf(plugin, access), db = idOf(input.db, '이슈 DB'), issue = idOf(input.issue, '이슈');
    const draft = () => idOf(input.id, '초안');
    switch (action) {
      case 'sched/draft/get': return get(db, issue, draft(), { version: Number.isInteger(input.version) ? input.version : null });
      case 'sched/draft/save': return isPerson(by) ? personDraft(db, issue, input) : fromAi(db, issue, input, { by });
      case 'sched/draft/edit': person(plugin, access); return edit(db, issue, draft(), input.body, input.fields);
      case 'sched/draft/revert': person(plugin, access); return revert(db, issue, draft(), Number.isInteger(input.version) ? input.version : null);
      case 'sched/draft/exec': {
        // A plugin's page runs a draft only after MoonerADE's dialog showed the person what it sends (the reviewed body and target, checked against the draft).
        if (access) { if (!access.confirmed || !input.reviewed) throw fault('FORBIDDEN', '플러그인의 초안 실행은 MoonerADE 확인 창에서 사용자가 허락해야 합니다.', 403); return exec(db, issue, draft(), { by, confirm: true, reviewed: input.reviewed }); }
        return exec(db, issue, draft(), { by, confirm: input.confirm === true, reviewed: by === 'user' ? input.reviewed : undefined });
      }
      case 'sched/draft/sent': person(plugin, access); return markSent(db, issue, draft());
      case 'sched/draft/remove': return remove(db, issue, draft(), { by });
      case 'sched/draft/fill': person(plugin, access); return fill(db, issue, input.answers);
      case 'sched/draft/source': {
        person(plugin, access);
        const ref = needDraft(await issues.issue(db, issue), draft()).target?.replyTo;
        if (!ref) throw bad('회신할 원본 메일 ID가 없습니다.');
        const message = await graph('GET', '/me/messages/' + encodeURIComponent(ref) + '?$select=webLink,subject');
        if (!/^https:\/\//i.test(message.webLink)) throw bad('Outlook이 원문 링크를 반환하지 않았습니다.');
        return { url: message.webLink, label: line(message.subject, 200) };
      }
      case 'sched/draft/outlook': person(plugin, access); return input.use ? resolveOutlook(db, issue, draft(), input.use) : syncOutlook(db, issue, draft(), { create: true });
      default: throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    }
  }
  // A draft a person starts by hand: no AI version, the text is theirs.
  async function personDraft(dbId, issueId, input) {
    const value = object(input);
    if (!DRAFT_CHANNELS.includes(value.channel)) throw bad(`초안 종류는 ${DRAFT_CHANNELS.join(', ')} 중 하나입니다.`);
    const target = cleanTarget(value.channel, value.target);
    return issues.update(dbId, issueId, async issue => {
      issue.drafts ??= [];
      if (issue.drafts.length >= DRAFT_LIMITS.drafts) throw fault('SCHED_LIMIT', `초안은 이슈 하나에 ${DRAFT_LIMITS.drafts}개까지입니다.`, 409);
      const draft = { id: newId(), channel: value.channel, title: line(value.title, 200), ...(value.to && { to: line(value.to, 1000) }), ...(value.subject && { subject: line(value.subject, 500) }), ...(Object.keys(target).length && { target }), versions: [], createdAt: now(), updatedAt: now(), editedAt: now() };
      const text = clip(String(value.body ?? ''), DRAFT_LIMITS.body);
      await write(fileOf(dbId, issueId, draft.id), text);
      setMarks(draft, text);
      issue.drafts.push(draft);
      issues.historyAdd(issue, { by: 'user', kind: 'draft', draft: draft.id, text: `${draft.title || draft.channel} 초안 만듦` });
      return { draft: { ...draft }, version: 0, kept: false };
    });
  }

  return { fromAi, get, edit, revert, exec, markSent, remove, syncOutlook, resolveOutlook, fill, route, actions: action, flush: () => { for (const timer of timers.values()) clearTimer(timer); timers.clear(); } };
}
