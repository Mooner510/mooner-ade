import { pluginApi as pluginRegistry } from '../../plugin-api/active.js';
import { listenMcpHttp } from '../../desktop/builtin-plugins/mcp-shared.mjs';
import { feedbackMcpDefinition } from './feedback-mcp.js';
import { createMcpGateway } from './mcp-gateway.js';
import { createArtifactAccount } from './artifact-account.js';
import { TODO_SERVER, todoMcpDefinition } from './chat-todos.js';
import { installedVersion, restartVersion } from './app-version.js';
import { createSystemInfo } from './system-info.js';
import http from 'node:http';
import { constants as bufferLimits } from 'node:buffer';
import { promises as fs } from 'node:fs';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { WebSocketServer } from 'ws';
import { createLocalRuntime, LocalProcesses, LocalTerminal, LocalWorkspace } from './runtime.js';
import { listIdes, openChoices, openPath, outsideTarget, resolveIdeTarget } from './ide.js';
import { codexAuthenticated } from './agents.js';
import { createClientErrorLog } from './client-error.js';
import { fault, text, readText, serial } from './files.js';
import { copyProjectEntries, createProjectEntry, deleteProjectEntries, moveDroppedFiles, moveProjectEntries, openProjectMedia, projectDirectory, readProjectFile, resolveProjectFile, resolveWorkspaceFile, writeProjectFile } from './project-files.js';
import { createTipClaims, validateUi, validateLayout, validateAppState, validAgentArgs, patchSettings, deviceSettingsPatch, ownerSettings, SETTINGS_LOCKED } from './ui-state.js';
import { discoverRepositories } from './repositories.js';
import { createGithub } from './github.js';
import { readTreeStates } from './tree-git.js';
import { commitDetails, commitFile, commitPatch, compareFiles, pathCommits, readLog, runOperation } from './git-log.js';
import { connectPtyHost } from './pty-client.js';
import { runningCommands, terminalProcesses } from './terminal-processes.js';
import { createProcessTable } from './process-table.js';
import { uploadOverSsh } from './ssh-upload.js';
import { createCliUpdater } from './claude-update.js';
import { createRemoteAgent } from './remote-agent.js';
import { createRemoteClaude, parseRemote, remoteScript, runRemote } from './remote-claude.js';
import { createTerminalStatus } from './terminal-status.js';
import { createTerminalBuffer } from './terminal-buffer.js';
import { createTerminalSize, typedInput, validSize } from './terminal-size.js';
import { watchProjectFiles } from './project-watch.js';
import { chatMcpServers, keyedChatIds, mcpHttpHeaders, mcpHttpServer, mcpServers as agentMcpServerList, readLiveClaudeSession, readTerminalSession, seedTerminalSession, setAgentMcpServers, setChatKey, setMcpGateway, syncClaudeSession, terminalAgentCommand, terminalSessionShell } from './terminal-sessions.js';
import { searchChats } from './chat-search.js';
import { listCliSessions, importCliSession, defaultClaudeDir } from './cli-sessions.js';
import { codexCliConversations, readCodexConversation } from './cli-conversations.js';
import { createAcpModelCache } from './acp-model-cache.js';
import { pickGrokModelList, readGrokInstalledCatalog } from './grok-models.js';
import { readSessionStats, sessionFiles, withSubagents } from './chat-stats.js';
import { closedChat, closedChats } from './closed-chats.js';
import { chatFolder, openChatSession, listChatSessions, listCommands, collectCommandMetadata, seedChat, seedFromTranscript, resolveModels, probeInit, probeAgentModels, readModelCatalog, claudeCatalogScope, refreshModelCatalog, fetchApiModelCatalog } from './chat.js';
import { DEFAULT_K, validMinK } from './chat-idle-compact.js';
import { resolveAgentCommand, resolveTerminalCommand, spawnAgent } from './agent-spawn.js';
import { readClaudeCache, transcriptOf } from './claude-cache.js';
import { UI_FRAME_CSP, UI_FRAME_HTML } from './ui-frame.js';
import { STAGE_FRAME_CSP, STAGE_FRAME_HTML } from './orch-stage-frame.js';
import { PAGE_FRAME_CSP, PAGE_FRAME_HTML } from './plugin-page-frame.js';
import { createPluginUi } from './plugin-ui.js';
import { setWaitTools, waitTools } from './wait-tools.js';
import { DEVICE } from './device-role.js';
import { createPanelState } from './plugin-panel-state.js';
import { createReadWatch, NotedMap, readChats, readProjects, READS } from './plugin-read.js';
import { createRemoteMedia, shrinkThroughApp } from './remote-media.js';
import { createRemoteUi, listFolders, gzipReply, cachedReply, CACHED_ACTIONS } from './remote-ui.js';
import { createLazyOutput, filledMessage, head, MAX_REPLY } from './lazy-output.js';
import { terminalAsks, terminalTitle } from './terminal-question.js';
import { chatLaunchFiles } from './chat-launch-files.js';
import { createAgentSettings } from './agent-settings.js';
import { readClaudeDefaults } from './claude-defaults.js';
import { TASK_AGENTS, createTaskStarter } from './task-dispatch.js';
import { createDeskHost } from './desk/host.js';
import { createRouter, routerArgs, ROUTER_PROMPT } from './desk/router.js';
import { runBtw } from './chat-btw.js';
import { SIDE_LIMIT } from './chat-side.js';
import { killAgentTree } from './agent-tree.js';
import { createTaskQueue, taskCap } from './task-queue.js';
import { toolsFor, callTool } from './orchestration/tools.js';
import { mcpConnection } from './scheduler/mcp-http.js';
import { readUserMcpServers } from './scheduler/user-mcp.js';
import { createOrchStore } from './orchestration/store.js';
import { createGroup } from './orchestration/group.js';
import { createAutoName } from './orchestration/autoname.js';
import { createReports } from './orchestration/reports.js';
import { createAutopost } from './orchestration/autopost.js';
import { createArtifacts } from './orchestration/artifacts.js';
import { appFrameCsp, appFrameHtml, appUrl } from './orchestration/app-frame.js';
import { createOrchRoutes } from './orchestration/routes.js';
import { LEGACY_MODEL, accountAllowed, effective, orchestrationSettings, validOrchestrationSettings } from './orchestration/settings.js';
import { devFolderCandidates } from './orchestration/discover.js';
import { createRunners } from './orchestration/runners.js';
import { createInbox } from './orchestration/inbox.js';
import { createLimits } from './orchestration/limits.js';
import { createQueue } from './orchestration/queue.js';
import { createLedger } from './orchestration/ledger.js';
import { NEGLECT, createBlocked } from './orchestration/blocked.js';
import { createAccess, extraFolder, scopeOf, withinScope } from './orchestration/access.js';
import { createClaims } from './orchestration/claims.js';
import { createNotes } from './orchestration/notes.js';
import { createRules } from './orchestration/rules.js';
import { setStandingRules } from './chat-prompt.js';
import { createChatKeys } from './orchestration/keys.js';
import { createSchedulerStore, RETENTION } from './scheduler/store.js';
import { createExecutor } from './scheduler/executor.js';
import { createSchedRoutes } from './scheduler/routes.js';
import { chatArtifacts } from './scheduler/artifacts.js';
import { createIssues } from './scheduler/issues.js';
import { createDrafts } from './scheduler/drafts.js';
import { createSiteServer } from './scheduler/site.js';
import { josa } from './scheduler/josa.js';
import { createEngine } from './scheduler/engine.js';
import { createQuiet } from './scheduler/quiet.js';
import { formatMessage as busMessage } from '../../desktop/builtin-plugins/agent-bus/bus.mjs';
import { finishLine, sharedGitState } from './orchestrator.js';
import { headOf as taskHead, taskMark } from './orchestration/changes.js';
import { builtinWorkspaceRequest, chatWorktreeRoute, peerWorktree, tidyChatWorktree } from './chat-worktree-routes.js';
import { isRepository, worktreePortEnv, worktreeRoot } from './chat-worktree.js';
import { worktreePorts } from './worktree-ports.js';
import { worktreeDefault } from './worktree-setup.js';
import { pluginPrompt, withPluginCommands } from './slash-commands.js';
import { createChatTextStore } from './chat-text.js';
import { MAX_CHAT_IMAGES, MAX_CHAT_SEND_BODY, MAX_IMAGE_BASE64, MAX_PREVIEW_CHARS } from './image-limit.js';
import { signatureGuard } from './agent-signature.js';
import { claudeBusy } from './claude-busy.js';
import { createWakaTime, PULSE } from './wakatime.js';
import { watchGitFolders } from './git-watch.js';
import { perfCounters } from './perf-counters.js';
import { createAgentAccounts, CLI as CLI_ACCOUNT, samePath } from './agent-accounts.js';
import { moveAccountRefs } from './account-refs.js';
import { accountKey, accountRotation, createAccountRotation, ROTATION_AGENTS } from './account-rotation.js';
import { accountRoles, createAccountRoles } from './account-roles.js';
import { crossOver, toolName } from './chat-cross.js';
import { claudeStateFile, cliFolder, createLoginSync, plantLogin } from './login-folders.js';
import { appSealer } from './secret-seal.js';
import { ensureCodexHome, readCodexIdentity } from './codex-home.js';
import { ensureClaudeHome, removeClaudeHome, readClaudeHomeIdentity, claudeHomeFor, createClaudeHomeHolds, knownSources, restoreSession, carrySession } from './claude-home.js';
import { createAccountLogins } from './account-login.js';
import { CLAUDE_TOKEN_MS, identifyToken, readToken, tokenEnd } from './account-token.js';
import { claudeProfile, discoverAccounts, resolveSource } from './account-discovery.js';
import { createApiSpend } from './api-spend.js';
import { createAccountResolver, createUsage, readClaudeLogin, renewClaudeLogin } from './usage.js';
import { createUsageLedger } from './usage-ledger.js';
import { buildSessionReport } from './usage-report.js';
import { detectShells, resolveShell, namedShell, checkAgents } from './shells.js';
import { chooseFolder } from './folder-dialog.js';
import { createFeedbackStore, issueTitle } from './feedback-store.js';
import { EFFORTS } from './chat-claude.js';
import { handoffMode } from './chat-plan.js';
import { runFeedbackDraft, FEEDBACK_MODELS, FEEDBACK_EFFORTS } from './feedback-agent.js';
import { createFeedbackQueue } from './feedback-queue.js';
import { DEFAULT_HUB_URL, anonymousDeviceId, fetchAnonymousStatus, postAnonymousFeedback } from './feedback-hub.js';
import { createFeedbackProgress, viewOf } from './feedback-progress.js';
import { deviceUUID, feedbackIdentity } from './feedback-identity.js';

const dataRoot = process.env.ADE_DATA_DIR || path.join(process.platform === 'win32' ? process.env.LOCALAPPDATA || os.homedir() : path.join(os.homedir(), 'Library', 'Application Support'), 'mooner-ade');
const chatText = createChatTextStore(dataRoot);
// Chat worktrees' ports (worktree-ports.js): one registry for every project of this data folder.
worktreePorts.configure({ file: path.join(dataRoot, 'worktree-ports.json') });
const pruneChatText = () => chatText.prune().catch(error => console.warn(`채팅 임시 파일 정리 실패: ${error.message}`));
const chatTextTimer = setInterval(pruneChatText, 60_000).unref();
void pruneChatText();
const webRoot = path.resolve(import.meta.dirname, '../../web/dist');
// ADE_DEV=1 serves the web UI through an in-process Vite dev server (same origin, so cookie auth keeps working) instead of web/dist.
const devWeb = process.env.ADE_DEV === '1', devTokenEnv = process.env.ADE_DEV_TOKEN ?? ''; // read here: both are removed from the environment below
// Whether the app's built-in Orchestrator V1 is on as this server starts (desktop main.js startServer); removed below too.
const orchestratorEnv = process.env.ADE_ORCHESTRATOR ?? '';
const verifyPluginsEnabled = devWeb && process.env.ADE_VERIFY_PLUGINS === '1' && !process.connected;
let verifyPlugins = null;
let verifyUsage = null;
let vite = null;
// HMR rides on the HTTP server so a leftover dev server from a crashed app cannot block the next run on a fixed port.
async function startVite(httpServer) {
  if (!devWeb) return;
  const webDir = path.resolve(import.meta.dirname, '../../web');
  const { createServer } = await import(pathToFileURL(createRequire(path.join(webDir, 'package.json')).resolve('vite')).href);
  // A crashing MSYS tool (Git Bash) drops a locked <tool>.exe.stackdump into its working directory; watching it fails with EBUSY.
  vite = await createServer({ root: webDir, appType: 'spa', server: { middlewareMode: true, hmr: { server: httpServer }, watch: { ignored: ['**/*.stackdump'] } } });
  // Vite leaves its file watcher's 'error' event unhandled, so one unwatchable file would take down the whole server.
  vite.watcher.on('error', error => console.warn(`Vite 파일 감시 오류 (${error.code || 'WATCH_FAILED'}): ${error.path || error.message}`));
}
// pnpm can install node-pty's prebuilt spawn-helper without the executable bit, which makes every spawn fail (posix_spawnp).
if (process.platform !== 'win32') {
  try {
    const helper = path.join(path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json')), 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    await fs.chmod(helper, 0o755);
  } catch { /* no prebuilt helper (source build) or node-pty missing; the readiness check reports it */ }
}
// With ADE_PTY_ENDPOINT (set by the app) terminals live in the pty-host process, so they outlive this server and an app update restart.
const ptyHost = process.env.ADE_PTY_ENDPOINT ? await connectPtyHost({ endpoint: process.env.ADE_PTY_ENDPOINT, token: process.env.ADE_PTY_TOKEN }).catch(error => { console.error(`pty-host 연결 실패, 서버 내부 PTY를 사용합니다: ${error.message}`); return null; }) : null;
// Another server took the host over, or the host ended: terminals opened from now on cannot be kept through a restart.
let ptyHostLost = false;
ptyHost?.onClose(() => { ptyHostLost = true; });
// Terminals inherit process.env: a server started from one (e.g. a test run) would otherwise take over the pty-host and orphan every live terminal.
// ADE_DEV likewise: an app launched from such a terminal would start in dev mode and look for Vite.
delete process.env.ADE_PTY_ENDPOINT; delete process.env.ADE_PTY_TOKEN; delete process.env.ADE_DEV; delete process.env.ADE_DEV_TOKEN; delete process.env.ADE_VERIFY_PLUGINS; delete process.env.ADE_ORCHESTRATOR;
// Same for Claude Code's session markers: an app launched from a Claude session would make every `claude` in its terminals a "child session" (no transcripts).
for (const name of ['CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN']) delete process.env[name];
const localPty = ptyHost ? null : await import('node-pty').catch(() => null);
// A host that went away mid-run: new terminals open in this process instead (they are then not kept through a restart).
let fallbackPty = null;
const pty = ptyHost
  ? { spawn: async (...args) => ptyHostLost ? (fallbackPty ??= await import('node-pty')).spawn(...args) : ptyHost.factory.spawn(...args) }
  : localPty;
const ptyFactory = pty || { spawn() { throw fault('PTY_UNAVAILABLE', 'node-pty 설치 또는 네이티브 빌드를 확인하세요.'); } };
await fs.mkdir(dataRoot, { recursive: true, mode: 0o700 });
const recordClientError = createClientErrorLog({ file: path.join(dataRoot, 'client-error.log') });
// Chat agents (not terminals) commit through a git hooks dir that strips agent signatures from commit messages.
const signatureEnv = await signatureGuard(dataRoot);
const installationUUID = await deviceUUID(dataRoot);
const projects = new NotedMap(() => { readWatch.touch('projects'); readWatch.touch('chats'); });
// The feedback inbox (feedback-store.js). Every screen is told when an item changes and fetches the list again.
const feedback = createFeedbackStore({ root: path.join(dataRoot, 'feedback'), onChange: id => { for (const socket of clients) send(socket, { type: 'feedback/changed', ...(id && { id }) }); } });
const pluginUi = createPluginUi();
// The pages plugins add to the scheduler (API v6 `ui.page`): the same reading of a screen's folder, another list.
const pluginPages = createPluginUi();
// The panels plugins add to the workspace (API v7 `ui.panels`), and what each asked to keep.
const pluginPanels = createPluginUi({ max: 128 });
const panelState = createPanelState({ read: () => readJson(path.join(dataRoot, 'plugin-panels.json'), null), write: value => writeJson(path.join(dataRoot, 'plugin-panels.json'), value) });
// A page or a panel of the plugin that is offered now (`panel` undefined: its scheduler page).
const pluginScreen = (id, panel) => panel === undefined ? pluginPages.list().some(page => page.id === id) : pluginPanels.list().some(item => item.id === id && item.panel === panel);
// What each approved plugin of API v6 declared it uses of the scheduler (`scheduler: { dbs, workflows }`) and whether it may use the workspace
// beyond it (`workspace`): every scheduler request of its process or its page is checked against this (scheduler/routes.js checkGrant).
let pluginGrants = new Map();
// Whoever draws the app's own screens: this PC's windows, and a device's page through the remote-access plugin (docs/REMOTE_UI.md).
const tellScreens = message => { for (const socket of clients) if (!socket.workspaceContract || socket.who === DEVICE) send(socket, message); };
// The lists panels read (API v7 `read`), and the news that one changed, for the windows' panels of the plugins that declared it.
const readList = async kind => kind === 'projects' ? readProjects(projects, await readJson(path.join(dataRoot, 'recent.json'), [])) : readChats(projects);
const readWatch = createReadWatch({
  wanted: kind => [...pluginGrants.values()].some(grant => grant.read.includes(kind)),
  read: readList,
  tell: kind => { for (const [id, grant] of pluginGrants) if (grant.read.includes(kind)) tellScreens({ type: 'plugin/page', plugin: id, op: 'changed', value: { read: kind } }); }
});
const remoteUi = createRemoteUi({ webRoot, frame: { csp: UI_FRAME_CSP, html: UI_FRAME_HTML }, stageFrame: { csp: STAGE_FRAME_CSP, html: STAGE_FRAME_HTML }, pageFrame: { csp: PAGE_FRAME_CSP, html: PAGE_FRAME_HTML }, feedbackFile: (id, name) => feedback.filePath(id, name) });
const feedbackIncoming = feedback.incomingDir;
await fs.mkdir(feedbackIncoming, { recursive: true, mode: 0o700 });
// Whether a plugin can submit for a signed-in account (pushed by the app as `feedback/status`). Without one, feedback goes to
// the Hub anonymously (feedback-hub.js), unless ADE_FEEDBACK_ANONYMOUS=0.
let pluginFeedback = { ok: false };
const feedbackAnonymous = process.env.ADE_FEEDBACK_ANONYMOUS !== '0', feedbackHubUrl = process.env.ADE_HUB_URL || DEFAULT_HUB_URL;
const feedbackAvailability = () => pluginFeedback.ok ? { ok: true, mode: 'account', ...(pluginFeedback.account && { account: pluginFeedback.account }) }
  : feedbackAnonymous ? { ok: true, mode: 'anonymous' }
  : { ok: false, reason: pluginFeedback.reason || '원격 접속 플러그인을 설치하고 로그인하면 피드백을 제출할 수 있습니다.' };
const feedbackRequests = new Map(); // id -> resolve, answers to `feedback/submit` sent to the app
// Making a picture small needs an image codec, which only the app has (nativeImage): ask it over IPC. Without the app (the server alone) there is none.
const appShrink = shrinkThroughApp({ send: (message, failed) => process.connected ? process.send(message, error => { if (error) failed(); }) : failed() });
const remoteMedia = createRemoteMedia({ shrink: appShrink.shrink });
let feedbackRequestId = 0;
// Asks the signed-in plugin (through the app) how far some of this account's feedback has come; the answer is `feedback/status-result`.
function statusThroughApp(keys, have) {
  if (verifyPlugins) return verifyPlugins.queryFeedbackStatus ? verifyPlugins.queryFeedbackStatus({ keys, have }) : Promise.resolve({ ok: false, error: { code: 'unsupported' } });
  if (!process.connected) return Promise.resolve({ ok: false, error: { code: 'unsupported' } });
  const id = ++feedbackRequestId;
  return new Promise(resolve => {
    const timer = setTimeout(() => { feedbackRequests.delete(id); resolve({ ok: false, error: { code: 'network_error', message: '플러그인이 제때 응답하지 않았습니다.' } }); }, 45_000);
    timer.unref();
    feedbackRequests.set(id, value => { clearTimeout(timer); resolve(value); });
    process.send({ type: 'feedback/status-query', id, keys, have }, error => { if (error) feedbackRequests.get(id)?.({ ok: false, error: { code: 'unsupported', message: error.message } }); });
  });
}
function submitThroughApp(meta, images) {
  if (verifyPlugins) return verifyPlugins.submitFeedback({ meta, images });
  if (!process.connected) return Promise.resolve({ ok: false, error: { code: 'FEEDBACK_UNAVAILABLE', message: 'MoonerADE 앱이 아니어서 계정으로 제출할 수 없습니다.' } });
  const id = ++feedbackRequestId;
  return new Promise(resolve => {
    // A little longer than the app's own wait for the plugin, so its answer (even a timeout) arrives first.
    const timer = setTimeout(() => { feedbackRequests.delete(id); resolve({ ok: false, error: { code: 'FEEDBACK_TIMEOUT', message: '앱이 제출 결과를 알려 주지 않았습니다. 잠시 뒤 다시 제출하세요.' } }); }, 130_000);
    timer.unref();
    feedbackRequests.set(id, value => { clearTimeout(timer); resolve(value); });
    process.send({ type: 'feedback/submit', id, meta, images }, error => { if (error) feedbackRequests.get(id)?.({ ok: false, error: { code: 'FEEDBACK_UNAVAILABLE', message: error.message } }); });
  });
}
const feedbackRunning = new Set(); // ids with an AI draft in flight in this process
let feedbackDevice = null;
// "제출" puts the item in the persistent queue (feedback-queue.js), which sends it when it can: through the signed-in plugin,
// or anonymously at most once per 5 minutes. The item id is the Hub's idempotency key, so a resend never doubles an issue.
const feedbackQueue = createFeedbackQueue({
  store: feedback, stateFile: path.join(feedback.root, 'queue.json'), availability: feedbackAvailability,
  // ADE_FEEDBACK_UNDO_MS: the undo window after "제출" (default 10 s; 0 = none).
  ...(process.env.ADE_FEEDBACK_UNDO_MS !== undefined && Number.isFinite(Number(process.env.ADE_FEEDBACK_UNDO_MS)) && { undoMs: Number(process.env.ADE_FEEDBACK_UNDO_MS) }),
  metaOf: item => ({ clientKey: item.id, title: issueTitle(item), body: item.body, types: item.types, source: item.source, appVersion, platform: `${process.platform}-${process.arch}` }),
  sendAccount: async (meta, images) => submitThroughApp({ ...meta, deviceUUID: installationUUID, ...await feedbackIdentity() }, images),
  sendAnonymous: async (meta, images) => postAnonymousFeedback({ hubUrl: feedbackHubUrl, deviceId: feedbackDevice ??= await anonymousDeviceId(feedback.root), meta: { ...meta, deviceUUID: installationUUID, ...await feedbackIdentity() }, images })
});
async function feedbackSubmit(id) {
  if (feedbackRunning.has(id)) throw fault('FEEDBACK_LOCKED', '이미 처리 중입니다.', 409);
  const item = await feedback.get(id);
  if (!item.body.trim()) throw fault('INVALID_INPUT', '내용을 쓴 뒤 제출하세요.');
  // No title written: the first line of the text becomes it.
  if (!item.title.trim()) await feedback.update(id, { title: item.body.split('\n').map(line => line.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? '' });
  if (item.source !== 'human' && !item.reviewed) throw fault('FEEDBACK_UNREVIEWED', 'AI가 쓴 초안은 직접 확인한 뒤에 제출할 수 있습니다.', 409);
  const available = feedbackAvailability();
  if (!available.ok) throw fault('FEEDBACK_UNAVAILABLE', available.reason || '지금은 피드백을 제출할 수 없습니다.', 503);
  return feedbackQueue.enqueue(id);
}
async function feedbackAiDraft(id, input) {
  if (feedbackRunning.has(id)) throw fault('FEEDBACK_LOCKED', '이미 처리 중입니다.', 409);
  const note = typeof input.note === 'string' ? input.note.slice(0, 4000) : '', context = typeof input.context === 'string' ? input.context.slice(0, 8000) : '';
  feedbackRunning.add(id);
  let previous;
  try {
    const item = await feedback.get(id);
    previous = item.status;
    await feedback.setStatus(id, 'drafting', { error: undefined }, { from: ['draft', 'review', 'failed'] });
    const draft = await runFeedbackDraft({ cwd: feedback.folder(id), images: feedback.imagesOf(item).map(image => image.path), model: { sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' }[input.model] ?? (FEEDBACK_MODELS.includes(input.model) ? input.model : 'claude-haiku-5-5'), effort: FEEDBACK_EFFORTS.includes(input.effort) ? input.effort : 'low', title: item.title, body: item.body, types: item.types, note, context, env: pluginEnv });
    // The types the person already picked stay; the AI's pick is only for a draft with none.
    return await feedback.setStatus(id, 'review', { title: draft.title || item.title, body: draft.body, types: item.types.length ? item.types : draft.types, source: 'ai', reviewed: false });
  } catch (error) {
    if (previous) await feedback.setStatus(id, previous === 'failed' ? 'draft' : previous, { error: `AI 작성 실패: ${error.message}` }).catch(() => {});
    throw error;
  } finally { feedbackRunning.delete(id); }
}
// Agents' drafts arrive as files; picked up when they appear (watchFeedback, once the server is up) and whenever the list is read.
let feedbackImport = Promise.resolve();
const importFeedback = () => (feedbackImport = feedbackImport.then(() => feedback.importIncoming()).catch(error => { console.warn(`피드백 초안을 가져오지 못했습니다: ${error.message}`); return []; }));
async function watchFeedback() {
  await feedback.recover().catch(error => console.warn(`피드백 상태를 복구하지 못했습니다: ${error.message}`));
  try {
    let importTimer = null;
    const watcher = fsSync.watch(feedbackIncoming, () => { clearTimeout(importTimer); importTimer = setTimeout(() => void importFeedback(), 300); });
    watcher.on('error', error => { watcher.close(); console.warn(`피드백 폴더 감시 오류: ${error.message}`); });
    watcher.unref();
  } catch (error) { console.warn(`피드백 폴더를 감시할 수 없습니다: ${error.message}`); }
  void importFeedback();
  feedbackQueue.kick();
  feedbackProgress?.start();
}
// Opening and closing are serialized per project only, so restoring many projects at startup does not queue them behind each other.
const openings = new Map();
const opening = id => { if (!openings.has(id)) openings.set(id, serial()); return openings.get(id); };
const registryWrite = serial();
const appStateFile = path.join(dataRoot, 'app-state.json');
const emptyAppState = { version: 1, openProjects: [], activeProjectId: '', settings: null };

function tellProjectLists() {
  for (const socket of clients) if (!socket.workspaceContract || socket.who === DEVICE) send(socket, { type: 'projects/changed' });
}

// Apply one sidebar operation to the latest saved list. Each window keeps its own selection.
function updateOpenProjects(change) {
  return registryWrite(async () => {
    const state = await readJson(appStateFile, emptyAppState);
    const openProjects = change(state.openProjects);
    if (openProjects === state.openProjects) return;
    const activeProjectId = openProjects.some(entry => entry.id === state.activeProjectId) ? state.activeProjectId : '';
    const next = validateAppState({ ...state, openProjects, activeProjectId });
    if (state.openProjects.some(entry => !openProjects.some(item => item.root === entry.root))) {
      await writeJson(path.join(dataRoot, 'app-state.prev.json'), state);
    }
    await writeJson(appStateFile, next);
    if (activeProjectId !== state.activeProjectId) applyAppState(next);
    tellProjectLists();
  });
}

function showProject({ id, root }) {
  return updateOpenProjects(list => {
    const sameProject = entry => entry.id === id || entry.root === root;
    const existing = list.find(sameProject);
    if (!existing) {
      if (list.length >= 64) throw fault('PROJECT_LIMIT', '사이드바에는 프로젝트를 최대 64개까지 열 수 있습니다.');
      return [...list, { id, root }];
    }
    if (existing.id === id && existing.root === root && !list.some(entry => entry !== existing && sameProject(entry))) return list;
    return list.flatMap(entry => entry === existing ? [{ id, root }] : sameProject(entry) ? [] : [entry]);
  });
}

function hideProject(id) {
  return updateOpenProjects(list => list.some(entry => entry.id === id) ? list.filter(entry => entry.id !== id) : list);
}
const tipFile = path.join(dataRoot, 'app-tips.json');
const claimTip = createTipClaims({ read: () => readJson(tipFile, null), write: state => writeJson(tipFile, state) });
const clients = new Set();
const sessions = new Set();
// The app window exchanges this per-process token for a session cookie; it is never written to disk.
// ADE_DEV=1 with ADE_DEV_TOKEN (64 hex chars) keeps the URL and the browser's session valid across the restarts `node --watch` does; without it every start is new.
const devToken = devWeb && /^[0-9a-f]{64}$/.test(devTokenEnv) ? devTokenEnv : '';
const bootstrap = devToken || randomBytes(32).toString('hex');
const devSession = devToken ? createHash('sha256').update(`ade-dev-session:${devToken}`).digest('hex') : '';
if (devSession) sessions.add(devSession);
const bootstrapMatches = token => typeof token === 'string' && token.length === bootstrap.length && timingSafeEqual(Buffer.from(token), Buffer.from(bootstrap));
// Earlier versions kept a reusable token for browser access.
await fs.rm(path.join(dataRoot, 'token'), { force: true });
let origin;
const appPackageFile = path.resolve(import.meta.dirname, '../../../package.json');
const appVersion = JSON.parse(await fs.readFile(appPackageFile, 'utf8').catch(() => '{}')).version || '0.0.0';
const wakatime = createWakaTime({ version: appVersion });
// How far each submitted feedback has come (feedback-progress.js, docs/FEEDBACK_STATUS.md): asked of the Hub now and then, quietly. ADE_FEEDBACK_STATUS=0 turns it off.
const feedbackProgress = process.env.ADE_FEEDBACK_STATUS === '0' ? null : createFeedbackProgress({
  store: feedback, appVersion, intervalMs: Number(process.env.ADE_FEEDBACK_STATUS_MS) || undefined, firstMs: process.env.ADE_FEEDBACK_STATUS_FIRST_MS === undefined ? undefined : Number(process.env.ADE_FEEDBACK_STATUS_FIRST_MS),
  canAsk: () => ({ anonymous: true, account: pluginFeedback.ok === true && pluginFeedback.statusQuery === true }),
  fetchers: {
    anonymous: async (keys, have) => fetchAnonymousStatus({ hubUrl: feedbackHubUrl, deviceId: feedbackDevice ??= await anonymousDeviceId(feedback.root), keys, have }),
    account: (keys, have) => statusThroughApp(keys, have)
  },
  log: { debug: message => { if (process.env.ADE_DEV) console.debug(message); } }
});
const withProgress = item => item.track ? { ...item, progress: viewOf(item.track, appVersion) } : item;
// Settings > AI 툴's accounts (subscription and ChatGPT logins, API keys, subscription tokens). Each chat keeps its own; see agent-accounts.js.
const agentSealer = appSealer();
const agentKeys = createAgentAccounts({ file: path.join(dataRoot, 'agent-accounts.json'), legacyFile: path.join(dataRoot, 'agent-keys.json'), sealer: agentSealer, homeFor: (agent, id) => path.join(dataRoot, `${agent}-homes`, id), plant: plantLogin });
await agentKeys.load();
// Signing in with the CLI itself is adding an account: what is signed in in its folder is in the list from the start, and followed from then on (login-folders.js).
let accountsFollowed = false; // the pages and chats are there to be told (set once the server is up to it, below)
const accountEnvironment = () => ({ ...process.env, ...(accountsFollowed ? pluginEnv() : {}) }); // the plugins are not known yet while the server starts
// Choosing an account signs the CLI in as it: its login takes the CLI's folder. The chats that run there on the account it had stop first (an idle CLI starts
// again with its next message); one that is answering is waited for. A server without the app (tests, beside the installed app) leaves the user's own folder alone.
const loginSync = createLoginSync({ accounts: agentKeys, env: accountEnvironment, onChange: agent => { if (!accountsFollowed) return; usage.forget(agent); accountsChanged(); },
  ready: () => accountsFollowed, mayWrite: at => Boolean(agentSealer) || at.viaVariable,
  busy: async (agent, id) => {
    const on = [...projects.values()].flatMap(project => [...project.chats.values()]).filter(chat => chat.agent === agent && chat.accountId?.() === id), working = on.filter(chat => chat.accountBusy());
    if (working.length) return working.length;
    // A chat the last server left running, whose project is not open yet: nothing says whether it is answering.
    const open = new Set(on.map(chat => chat.id));
    for (const { meta } of chatProcHost ? await ptyHost.listProcs().catch(() => []) : []) {
      if (meta?.agent !== agent || typeof meta.chatId !== 'string' || typeof meta.projectId !== 'string' || projects.get(meta.projectId)?.chats.has(meta.chatId)) continue;
      const saved = /^[\w-]{1,128}$/.test(meta.projectId) ? await readJson(path.join(chatFolder(path.join(dataRoot, meta.projectId), meta.chatId), 'meta.json'), null).catch(() => null) : null;
      if (!open.has(meta.chatId) && saved?.account === id) open.add(meta.chatId);
    }
    if (open.size > on.length) return open.size - on.length;
    return (await Promise.all(on.map(chat => chat.releaseAccount()))).filter(released => !released).length;
  } });
// Subscription logins added before organizations were told apart know their person only: read the organization from the account's own folder (no network),
// so the same e-mail in another organization is not mistaken for them and their usage can be split.
for (const account of agentKeys.status().agents.claude.accounts) {
  if (account.kind !== 'claude-login' || account.identity?.org || !account.home) continue;
  const read = await readClaudeHomeIdentity(account.home).catch(() => null);
  if (read && (read.org || read.accountKey !== account.identity?.accountKey)) await agentKeys.update('claude', account.id, { identity: { accountKey: read.accountKey, email: read.email, plan: read.plan, org: read.org } }).catch(() => {});
}
const apiSpend = createApiSpend({ file: path.join(dataRoot, 'api-key-spend.json') });
await apiSpend.load();
const accounts = createAccountResolver();
await loginSync.checkAll();
// The settings ADE shares with the CLIs live in the CLIs' own files (agent-settings.js); the pages and the chats follow a change made on either side.
const settingsFolder = agent => cliFolder(agent, { env: accountEnvironment() }).folder;
const agentSettings = createAgentSettings({ file: path.join(dataRoot, 'agent-settings.json'), folderOf: settingsFolder, homes: path.join(dataRoot, 'claude-homes'),
  onChange: agent => { if (accountsFollowed) agentSettingsChanged(agent); } });
await agentSettings.load();
// Before anything else reads them: settings, orchestrations and jobs that name the CLI's login name its account.
await moveAccountRefs(dataRoot, agent => agentKeys.movedId(agent)).catch(error => console.warn(`저장된 계정 이름을 옮기지 못했습니다: ${error.message}`));
const usage = createUsage({ version: appVersion, account: accounts, renewLogin: env => renewClaudeLogin({ env, base: pluginEnv() }), accountLogin: (provider, id) => {
  const found = agentKeys.get(provider, id);
  if (!found) return agentKeys.unnamed(provider, id) ? null : { missing: true };
  if (found.kind === 'key' || found.kind === 'env') return { key: true };
  if (found.inPlace) return { home: found.viaVariable ? found.home : '' };
  if (found.kind === 'token') { const token = agentKeys.tokenOf(provider, id); return token ? { token, account: provider === 'codex' ? String(found.identity?.accountKey ?? '').replace(/^codex:/, '') : '' } : { missing: true }; }
  if (found.kind === 'codex-login' || found.kind === 'claude-login') return { home: found.home };
  return null;
} });
const ledger = createUsageLedger({ root: path.join(dataRoot, 'usage-ledger'), deviceId: installationUUID, keyOf: (provider, key) => apiSpend.idOf(provider, key) });
// The window's active project (app-state.json), for what runs with no project of its own (a global Command's terminal, its tool list and `ade` steps).
// chatConcurrency: 설정 › 채팅 › 동시에 일하는 채팅 수, the cap of the queue of tasks sent with 새 작업 보내기 (task-queue.js), made just below the chats.
let chatConcurrency = taskCap(undefined), taskQueue = null;
let defaultChatBypass = false, defaultChatMode;
let activeProjectId = '', terminalShell = '', feedbackAgentTool = true, claudeSyncedPlugins = true, mcpTrust = {};
// 채팅 › 입력 › 다음 메시지 제안, 채팅 › 오래 걸리는 작업 › 한도 초기화 뒤 이어서 하기, 일하는 동안 잠자기 방지.
let promptSuggestions = true, limitResume = false, keepAwake = true, interactiveUi = true;
// 설정 › AI 툴 › 여러 계정: the accounts chats go on with when one is used up, the one artifacts are made on (account-rotation.js), and which does what kind of work (account-roles.js).
let rotationSettings = accountRotation(undefined), artifactAccount = '', workRoles = accountRoles(undefined);
const rotation = createAccountRotation({ settings: () => rotationSettings, account: (id, agent = 'claude') => agentKeys.get(agent, id), readUsage: (id, agent = 'claude') => usage.status(agent, { account: id }) });
const artifactPages = createArtifactAccount({ chosen: () => artifactAccount, find: id => agentKeys.get('claude', id), launch: id => agentKeys.launch('claude', id), env: () => pluginEnv(), recover: () => checkAgents({ force: true }) });
const roleWork = createAccountRoles({
  roles: () => workRoles, artifactAccount: () => artifactAccount, find: (agent, id) => agentKeys.get(agent, id), room: (agent, id, model) => rotation.room(agent, id, model), authOf: (agent, id) => agentKeys.authOf(agent, id),
  host: {
    main: (projectId, id) => { const chat = projects.get(projectId)?.chats.get(id); return chat && !chat.role() ? chat : null; },
    open: (projectId, id) => projects.get(projectId)?.chats.get(id) ?? null,
    settled: id => crossings.get(id)?.catch(() => {}),
    owns: self => chatKeys.valid(String(self.projectId), String(self.chatId), self.key),
    async seed(projectId, main, id, meta) { const project = projects.get(projectId); await seedChat({ directory: project.directory, id, events: [], meta }); return openChat(project, id, { cwd: main.cwd, agent: meta.agent }); },
    reopen(projectId, main, side) { const project = projects.get(projectId); return project.chatOpen(async () => project.chats.get(side.id) ?? openChat(project, side.id, { cwd: main.cwd, agent: side.agent ?? main.agent })); },
    close: (projectId, id) => closeSide(projects.get(projectId), id, true)
  }
});
// The orchestration mode and the scheduler name the accounts of their own work.
const roleServer = project => context => project.internal || readingSchedulerChat(project.id, context.chatId) ? null : roleWork.server(context, keyedChatIds(context));
// The orchestration mode's app-wide defaults (docs/ORCHESTRATOR.md), as saved in the app settings.
let orchSettings = orchestrationSettings();
// How much run history the scheduler keeps (docs/SCHEDULER.md "보관"): the store reads this object on each write, so a change applies at once.
const schedRetention = { ...RETENTION };
function applyAppState(state) {
  defaultChatMode = state?.settings?.chatDefaultPermission; defaultChatBypass = defaultChatMode === 'bypassPermissions';
  activeProjectId = typeof state?.activeProjectId === 'string' ? state.activeProjectId : '';
  if (feedbackAgentTool !== (state?.settings?.feedbackAgentTool !== false)) { feedbackAgentTool = !feedbackAgentTool; applyMcpServers(); }
  claudeSyncedPlugins = state?.settings?.claudeSyncedPlugins !== false; // read at every start of a Claude child (chatLaunchFiles `syncedOff`)
  promptSuggestions = state?.settings?.promptSuggestions !== false;
  limitResume = state?.settings?.limitResume === true;
  const rotationNow = accountRotation(state?.settings?.accountRotation), rotationMoved = JSON.stringify(rotationNow) !== JSON.stringify(rotationSettings);
  rotationSettings = rotationNow;
  const rolesBefore = JSON.stringify([workRoles, artifactAccount]);
  if (artifactAccount !== (state?.settings?.artifactAccount ?? '')) { artifactAccount = state?.settings?.artifactAccount ?? ''; artifactPages.changed(); } // a chat reads it at every start of its Claude child, and before each message (chat.js launchStale)
  workRoles = accountRoles(state?.settings?.accountRoles); // read like the one above
  const rolesMoved = JSON.stringify([workRoles, artifactAccount]) !== rolesBefore;
  if (rotationMoved || rolesMoved) for (const project of projects.values()) for (const chat of project.chats.values()) { if (rotationMoved) chat.resyncRotation?.(); if (rolesMoved) chat.refreshRoles?.(); }
  interactiveUi = state?.settings?.interactiveUi !== false; // for the chats the server itself opens for the desk
  keepAwake = state?.settings?.keepAwake !== false; tellAwake();
  terminalShell = typeof state?.settings?.terminalShell === 'string' ? state.settings.terminalShell : '';
  mcpTrust = state?.settings?.mcpTrust ?? {};
  const keptDays = orchSettings.tasks.keepDays;
  orchSettings = orchestrationSettings(state?.settings?.orchestration);
  // A changed keep time applies to what is already closed now, not at the next hourly look (the startup sweep covers the first read).
  if (orchSettings.tasks.keepDays !== keptDays) void orchLedger.sweep().catch(() => {});
  wakatime.configure(state?.settings?.wakatime === true, { ai: state?.settings?.wakatimeAiSync === true });
  const cap = taskCap(state?.settings?.chatConcurrency);
  if (cap !== chatConcurrency) { chatConcurrency = cap; taskQueue?.poke(); } // a higher cap starts what waits now
  const keep = state?.settings ?? {};
  schedRetention.runs = Number.isInteger(keep.schedKeepRuns) ? keep.schedKeepRuns : RETENTION.runs;
  schedQuiet.configure(keep.schedQuiet);
  schedRetention.outputBytes = Number.isInteger(keep.schedKeepOutputKB) ? keep.schedKeepOutputKB * 1024 : RETENTION.outputBytes;
}
async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
async function writeJson(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { await fs.writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, file); }
  finally { await fs.unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}
function send(socket, value, text) {
  if (socket.readyState !== 1) return;
  if (socket.bufferedAmount > 4 * 1024 * 1024) return socket.close(1013, 'Reconnect to replay');
  // A remote session that saves data gets the message as its filter shapes it (lazy-output.js), possibly later or not at all.
  if (socket.lazy) socket.lazy.message(value); else deliver(socket, value, text);
}
// The user's own device (through the built-in remote plugin) also gets what the contract keeps from other plugins: that a CLI setting or a sent task changed
// (it asks for the rest itself), and the settings only the user may change.
const DEVICE_EVENTS = new Set(['agent-settings/changed', 'task/changed']);
function deviceEvent(contract, value) {
  if (DEVICE_EVENTS.has(value.type)) return value;
  const outgoing = contract.event(value);
  if (value.type !== 'settings/changed') return outgoing;
  const own = ownerSettings(value.settings);
  return Object.keys(own).length ? { ...(outgoing ?? { type: value.type }), settings: { ...outgoing?.settings, ...own } } : outgoing;
}
// `text`: the message's JSON, made once for all the sockets that get it as it is (a streaming chat publishes its whole state several times a second to every window).
function deliver(socket, value, text) {
  if (socket.readyState !== 1) return;
  const outgoing = !socket.workspaceContract ? value : socket.who === DEVICE ? deviceEvent(socket.workspaceContract, value) : socket.workspaceContract.event(value);
  if (!outgoing) return;
  const body = outgoing === value && text ? text() : JSON.stringify(outgoing);
  perfCounters?.ws(value.type, body.length);
  socket.send(body);
}
// Every outbound message carries its project so a socket subscribed to several projects can route it.
// `compact`: the same news for a desktop window that keeps the rest itself (a chat state patch); a data-saving remote session and a plugin's workspace
// session filter the full message their own way.
function broadcast(project, value, compact = null) {
  const message = { ...value, projectId: project.id }, small = compact && { ...compact, projectId: project.id };
  let json = null, smallJson = null;
  const text = () => json ??= JSON.stringify(message), smallText = () => smallJson ??= JSON.stringify(small);
  for (const socket of clients) if (socket.projects.has(project.id)) {
    if (small && !socket.lazy && !socket.workspaceContract) send(socket, small, smallText); else send(socket, message, text);
  }
}
// `files`: the paths a Git operation stopped on (local changes in the way), listed in the dialog that offers to work around them.
const errorValue = error => ({ code: error.code || 'OPERATION_FAILED', message: error.message || '작업에 실패했습니다.', ...(Array.isArray(error.files) && { files: error.files }) });

// A live pid alone does not prove ownership: Windows reuses pids quickly, so a crashed server's lock can name an unrelated process.
// Running servers refresh their locks' mtime; a lock left untouched past LOCK_STALE_MS is abandoned.
const LOCK_STALE_MS = 2 * 60 * 1000;
async function lock(directory) {
  const file = path.join(directory, 'server.lock');
  try { const handle = await fs.open(file, 'wx', 0o600); await handle.writeFile(String(process.pid)); await handle.close(); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(await fs.readFile(file, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1) throw fault('PROJECT_LOCKED', '프로젝트 잠금 파일을 확인하세요.', 409);
    try { process.kill(pid, 0); }
    catch (probe) {
      if (probe.code === 'ESRCH') { await fs.unlink(file); return lock(directory); }
      throw probe;
    }
    if (Date.now() - (await fs.stat(file)).mtimeMs > LOCK_STALE_MS) { await fs.unlink(file); return lock(directory); }
    throw fault('PROJECT_LOCKED', '이 저장소를 연 서버가 이미 실행 중입니다.', 409);
  }
  return file;
}

async function repoWorktree(project, repo) {
  const target = path.join(project.directory, 'worktrees', repo.id);
  const branch = `ade/repo-${repo.id}`;
  const trees = await repo.sourceRuntime.git.worktrees();
  try {
    await fs.realpath(target);
    if (trees.some(tree => path.resolve(tree.worktree) === path.resolve(target))) return { path: target, branch };
    throw fault('WORKTREE_PATH_CONFLICT', 'worktree 경로에 다른 폴더가 있습니다.', 409);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (trees.some(tree => tree.branch === `refs/heads/${branch}`)) throw fault('WORKTREE_EXISTS', '저장소 worktree가 다른 경로에 있습니다.', 409);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const existingBranch = await repo.sourceRuntime.processes.exec('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo.path });
  if (existingBranch.exitCode === 0) {
    const added = await repo.sourceRuntime.processes.exec('git', ['worktree', 'add', '--', target, branch], { cwd: repo.path });
    if (added.exitCode !== 0) throw new Error(added.stderr.trim() || 'worktree 생성 실패');
  } else {
    await repo.sourceRuntime.git.createWorktree(target, branch);
  }
  return { path: target, branch };
}

function selectedRepository(project, input) {
  if (!project.multiRepo) return null;
  const repo = project.repositories.find(item => item.id === text(input.repositoryId, '저장소'));
  if (!repo) throw fault('NOT_FOUND', '저장소를 찾을 수 없습니다.', 404);
  return repo;
}

function repositoryRuntime(project, repo) {
  return repo.worktreeEnabled
    ? createLocalRuntime({ root: repo.worktreePath, ptyFactory })
    : repo.sourceRuntime;
}

// `internal`: a project of ADE's own (the orchestrators' home, orchestration/routes.js). It is never listed among the user's projects, nothing in it
// is watched, and only its chats can be reached (see `route`).
// `headless`: opened for a runner (orchestration/runners.js), not by a window: it is not put on the recent list and nothing is watched until a
// window opens the same folder (`surfaceProject`), so a large folder costs nothing while only an agent works in it.
async function openProject(requested, { internal = false, headless = false, show = false, remember = true } = {}) {
  const root = await fs.realpath(text(requested, '프로젝트 경로'));
  if (!(await fs.stat(root)).isDirectory()) throw fault('INVALID_PROJECT', '폴더를 선택하세요.');
  const runtime = createLocalRuntime({ root, ptyFactory });
  const discovered = await discoverRepositories(root, runtime.processes);
  const id = !discovered.multiRepo && discovered.repositories[0] ? discovered.repositories[0].id : createHash('sha256').update(root).digest('hex');
  return opening(id)(async () => {
    if (projects.has(id)) {
      const open = projects.get(id);
      if (!headless && !internal) await surfaceProject(open, remember && (show || !open.watcher));
      if (show) await showProject(open);
      return open;
    }
    const directory = path.join(dataRoot, id);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const lockFile = await lock(directory);
    try {
      const saved = await readJson(path.join(directory, 'state.json'), {});
      // Only the layout and per-repository worktree choices are kept; older versions also stored agent conversations here.
      const state = { ui: saved.ui || {}, gitRepositories: saved.gitRepositories || {} };
      state.ui.gitRepositoryId ||= discovered.repositories[0]?.id || '';
      const repositories = discovered.repositories.map(repo => ({
        ...repo,
        sourceRuntime: createLocalRuntime({ root: repo.path, ptyFactory }),
        worktreeEnabled: state.gitRepositories[repo.id]?.worktreeEnabled === true,
        worktreePath: path.join(directory, 'worktrees', repo.id),
        branch: `ade/repo-${repo.id}`
      }));
      const project = { id, root, directory, lockFile, runtime, state, ...(internal && { internal: true }), ...(headless && !internal && { headless: true }), multiRepo: discovered.multiRepo, repositories, terminals: new Map(), openingTerminals: 0, chats: new NotedMap(() => readWatch.touch('chats')), openingChats: 0, chatOpen: serial(), mutation: serial(), persist: serial(), fsVersion: 0, gitStats: new Map(), gitStatus: new Map() };
      project.save = () => project.persist(() => writeJson(path.join(directory, 'state.json'), state));
      for (const repo of repositories) if (repo.worktreeEnabled) await repoWorktree(project, repo);
      await project.save();
      if (!internal && !headless) await surfaceProject(project, remember);
      // Adopt before registering: a snapshot taken in between would show live host terminals as dead and the UI would reopen/prune them.
      await adoptTerminals(project);
      projects.set(id, project);
      await adoptChats(project);
    } catch (error) { await fs.unlink(lockFile); throw error; }
    const project = projects.get(id);
    if (show) await showProject(project);
    return project;
  });
}
// A window opened this project: it joins the recent list and its files and Git state are watched from now on.
async function surfaceProject(project, recordVisit) {
  if (project.internal || (project.watcher && !recordVisit)) return;
  delete project.headless;
  if (recordVisit) await registryWrite(async () => {
    const recent = await readJson(path.join(dataRoot, 'recent.json'), []);
    const sameProject = item => item.id === project.id || item.root === project.root;
    const pinned = recent.some(item => sameProject(item) && item.pinned);
    const opened = { id: project.id, root: project.root, openedAt: Date.now(), ...(pinned && { pinned: true }) };
    await writeJson(path.join(dataRoot, 'recent.json'), trimRecent([opened, ...recent.filter(item => !sameProject(item))]));
    readWatch.touch('projects');
    tellProjectLists();
  });
  if (!project.watcher) {
    project.watcher = watchProject(project);
    await syncGitWatch(project);
  }
}
function registerTerminal(project, id, native, cwd, initial = '', startedAt = Date.now()) {
  // Progress reports (OSC 9;4) name no program; they count as agent status once this terminal's agent is identified.
  const status = createTerminalStatus(data => native.write(data), () => terminal.agent);
  status.feed(initial, true);
  // Adopted terminals start above any sequence the window saw from a previous server, or it would drop their replay as stale.
  const remoteAgent = createRemoteAgent(); remoteAgent.feed(initial);
  // `stream` names this buffer, so a client's `since` offset is only honoured against the output it counted (an adopted
  // terminal keeps its id but starts a new buffer). `startedAt`/`activeAt`/`inputAt` tell remote devices when it was last used.
  const now = Date.now();
  const terminal = { native, cwd, buffer: createTerminalBuffer(undefined, initial), sequence: initial ? now : 0, exited: false, status, remoteAgent, pending: '', flushTimer: null,
    stream: randomUUID().slice(0, 8), startedAt: Number.isSafeInteger(startedAt) ? startedAt : now, activeAt: initial ? now : null, inputAt: null };
  project.terminals.set(id, terminal);
  // Every viewer draws at the PTY's real size, so each change goes to all of them (including the one that asked for it).
  terminal.sizing = createTerminalSize(native, validSize(native.size), size => broadcast(project, { type: 'terminal/size', id, ...size }));
  // The starting size too: a first report of the same size changes nothing, so it would never be announced otherwise.
  if (terminal.sizing.size) broadcast(project, { type: 'terminal/size', id, ...terminal.sizing.size });
  // A client subscribed before the terminal existed gets no replay for it, only every chunk from the first: naming the
  // buffer lets it count that output from 0 and later resubscribe with `since` (see `subscribe`).
  broadcast(project, { type: 'terminal/stream', id, stream: terminal.stream, offset: terminal.buffer.written, sequence: terminal.sequence });
  // Output goes out in 5 ms batches (as in VS Code): a busy TUI emits many small chunks, and each one cost a message, a parse and an xterm write.
  // `sequence` still counts every chunk, so a follow-up check against it also rejects output that is not sent yet.
  terminal.flush = () => {
    clearTimeout(terminal.flushTimer); terminal.flushTimer = null;
    if (!terminal.pending) return;
    const data = terminal.pending, current = status.status; terminal.pending = ''; terminal.statusKey = JSON.stringify(current);
    broadcast(project, { type: 'terminal', id, data, sequence: terminal.sequence, status: current });
  };
  native.onData(data => {
    const wasWorking = status.status?.state === 'working';
    status.feed(data); const remoteChanged = remoteAgent.feed(data);
    if (terminal.agent && !terminal.ssh && (wasWorking || status.status?.state === 'working')) wakatime.markAiActivity();
    terminal.buffer.append(data); terminal.sequence++; terminal.pending += data; terminal.activeAt = Date.now();
    if (data.includes('\x1b]')) terminal.title = terminalTitle(data) ?? terminal.title;
    terminal.flushTimer ??= setTimeout(terminal.flush, 5);
    // Over ssh the output is the only evidence of the remote agent, so a start or exit is reported at once instead of on the next poll.
    if (remoteChanged && terminal.ssh && terminal.agent !== remoteAgent.agent) { terminal.agent = remoteAgent.agent; broadcast(project, { type: 'terminal/agent', id, agent: terminal.agent, ssh: true }); broadcastStatus(project, id, terminal); }
  });
  native.onExit(event => { terminal.flush(); terminal.exited = true; project.terminals.delete(id); broadcast(project, { type: 'terminal/exit', id, ...event }); });
  return terminal;
}
// The progress fallback depends on the identified agent, so a new identification can change the status without any new output.
function broadcastStatus(project, id, terminal) {
  const next = terminal.status.status, key = JSON.stringify(next);
  if (key !== terminal.statusKey) { terminal.statusKey = key; broadcast(project, { type: 'terminal/status', id, status: next }); }
}
// Terminals that kept running in the pty-host while the previous server was replaced come back under their old ids.
async function adoptTerminals(project) {
  if (!ptyHost) return;
  for (const item of await ptyHost.list().catch(() => [])) {
    if (item.meta?.projectId !== project.id || project.terminals.has(item.meta.id)) continue;
    try { const native = await ptyHost.attach(item.key); registerTerminal(project, item.meta.id, native, item.meta.cwd, native.initial, item.meta.startedAt); } catch { /* exited in the meantime */ }
  }
}
// Chat agents run in the pty-host when it can keep piped processes, so they outlive this server (an update, a dev reload, the app left in the
// background); a host lost mid-run leaves new agents in this process, as they used to be.
const chatProcHost = ptyHost?.procs ? {
  spawnProc: (file, args, { cwd, env, meta }) => {
    if (ptyHostLost) return spawnAgent(file, args, { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const command = resolveAgentCommand(file, args, { env }); // here, not in the host: one handed over by an update runs older code
    return ptyHost.spawnProc(command.file, command.args, { cwd, env, meta });
  },
  attachProc: (key, after) => ptyHostLost ? Promise.reject(new Error('pty-host disconnected')) : ptyHost.attachProc(key, after)
} : null;
// Streamed text arrives a few characters at a time, often hundreds of pieces a second; each one used to go to every window as its own message.
// Pieces of the same block go out together within DELTA_MS (20 steps a second still read as a continuous stream, and the pane renders its Markdown a few
// times less often) (any other event of the chat, the end of its turn included, sends them first).
const DELTA_MS = 50, JOINED_PHASES = new Set(['text', 'thinking', 'toolInput']), heldDeltas = new Map();
function flushDelta(key) {
  const held = heldDeltas.get(key);
  if (!held) return;
  heldDeltas.delete(key); clearTimeout(held.timer);
  broadcast(held.project, { type: 'chat/event', id: held.id, event: held.event });
}
function chatEventOut(project, id, event) {
  const key = `${project.id}\0${id}`, held = heldDeltas.get(key);
  if (event?.kind === 'delta' && JOINED_PHASES.has(event.phase) && typeof (event.text ?? '') === 'string') {
    const last = held?.event;
    if (last && last.phase === event.phase && last.messageId === event.messageId && last.index === event.index && last.parentToolUseId === event.parentToolUseId) { last.text += event.text ?? ''; return; }
    flushDelta(key);
    const timer = setTimeout(() => flushDelta(key), DELTA_MS); timer.unref();
    heldDeltas.set(key, { project, id, event: { ...event, text: event.text ?? '' }, timer });
    return;
  }
  flushDelta(key);
  broadcast(project, { type: 'chat/event', id, event });
}
function tellAppUpdate(state) {
  const message = { type: 'app/update', state };
  for (const socket of clients) if (!socket.workspaceContract || socket.who === DEVICE) send(socket, message);
}
function tellUsage(agent, account) {
  const message = { type: 'usage/changed', provider: agent, account: account || 'cli' };
  for (const socket of clients) if (!socket.workspaceContract || socket.who === DEVICE) send(socket, message);
}
// What the user last picked in a project, per agent, for the next new chat (last-picks.json): `pick` entries with a null value are forgotten. An orchestrator or a
// runner keeps what it runs on in its own chat, so it is not remembered.
async function rememberPick(project, chat, pick) {
  if (!Object.keys(pick).length || chat.role()) return;
  const file = path.join(project.directory, 'last-picks.json'), all = await readJson(file, {}).catch(() => ({}));
  const merged = Object.fromEntries(Object.entries({ ...all[chat.agent], ...pick }).filter(([, value]) => value != null));
  await writeJson(file, { ...all, [chat.agent]: merged }).catch(() => {});
}
async function openChat(project, id, { cwd, agent, defaults }) {
  const chat = await openChatSession({ directory: project.directory, id, projectId: project.id, cwd, agent, env: chatEnv(agent), executableArgs: chatArgs(agent), procHost: chatProcHost,
    accounts: chatAccounts(agent), trusted: () => [...(mcpTrust[agent] ?? []), ...(agent === 'claude' ? agentSettings.values('claude').trusted : [])], idleCompact: idleCompactSetting, suggestions: () => promptSuggestions, limitResume: () => limitResume, cliValues: agent === 'codex' ? () => agentSettings.values('codex') : null, settingsDir: agent === 'claude' || agent === 'codex' ? () => settingsFolder(agent) : null, startMode: () => agentSettings.startMode(), spend: apiSpend,
    // A runner's tag goes into its messages, not its instructions, unless the context rules are off (orchestration/settings.js contextMode, chat-prompt.js busPrompt).
    tagInMessage: () => orchSettings.contextMode !== 'off',
    // What else a running agent keeps from its start (chat.js launchKey): the app it was started by (the built-in plugins' tools come with it) and the
    // orchestration tools of its role. A process an update or a restart left running is replaced before its next turn when these differ.
    // A changed cache lifetime counts too: it is meant to hold from the next answer on.
    launchStamp: role => `${appVersion}:${role ? createHash('sha256').update(JSON.stringify(toolsFor(role))).digest('hex').slice(0, 16) : ''}${agent === 'claude' && agentSettings.values('claude').cacheTtl !== 'auto' ? `:${agentSettings.values('claude').cacheTtl}` : ''}`,
    onModePicked: permissionMode => { const chat = project.chats.get(id); if (chat) void rememberPick(project, chat, { permissionMode, modeAt: Date.now() }); },
    // An orchestrator whose session ADE swapped starts the new one from what ADE's records say (orchestration/thin.js).
    primer: (orchId, options) => orchRunners.primer(orchId, options),
    // The model of an orchestrator changed: a quiet, big conversation goes on in a new session instead of being written again for the new model.
    modelSwap: (orchId, chat) => orchRunners.swapForModel(orchId, chat),
    // The chat's own account decides its plan usage and limits: two chats of one project on different accounts read different numbers.
    readUsage: (provider, options) => {
      const chat = project.chats.get(id), dir = chat?.usageDir?.();
      return verifyUsage?.(provider) ?? usage.status(provider, { ...options, project, account: chat?.accountId?.() ?? undefined, ...(dir && { dir }) });
    }, rotation: ROTATION_AGENTS.includes(agent) ? rotation : null, cross: ROTATION_AGENTS.includes(agent) ? target => crossChat(project, id, target) : null, artifactAway: account => artifactPages.away(account), roles: roleServer(project), onChildEnd: () => artifactPages.end(id), acpModels: agent === 'grok' ? dir => grokModels.bind(grokModels.key(dir, agentKeys.signature(agent))) : null,
    onEvent: event => { if (event.kind === 'tool_result' || event.kind === 'result') wakatime.markAiActivity(); chatEventOut(project, id, event); orchRunners.onChatEvent(project.id, id, event); schedExecutor.onChatEvent(project.id, id, event); orchInbox.onChatEvent(project.id, id, event); orchAutopost.onChatEvent(project.id, id, event); orchArtifacts.onChatEvent(project.id, id, event); if (!project.internal) { orchClaims.onChatEvent(project.id, id, event); deskHost.onChatEvent(project.id, id, event); } }, onState: (state, patch) => { if (state.helper) roleWork.onState(project.id, id, state); broadcast(project, { type: 'chat/state', id, state }, patch && { type: 'chat/state', id, state: patch, patch: true }); readWatch.touch('chats'); taskQueue?.poke(); if (!project.internal) deskHost.onChatState(id, state); if ((state.role === 'runner' || state.role === 'orchestrator') && state.orch) orchGroup.touch(state.orch); if (state.role === 'orchestrator' && state.orch) void orchAutoName.touch(state.orch, { chatTitle: project.chats.get(id)?.ownTitle?.() ?? state.chatTitle }); },
    // A runner takes no message while a spending rule of its orchestrator covers it (orchestration/limits.js).
    guard: () => { const chat = project.chats.get(id); return chat?.role?.() === 'runner' ? orchLimits.guard(chat.orch(), id) : undefined; },
    prepare: chatLaunchFiles(dataRoot, { syncedOff: () => !claudeSyncedPlugins, preload: context => schedExecutor.preload(context.projectId, context.chatId), artifacts: artifactPages, roles: roleServer(project) }), recover: () => checkAgents({ force: true }), defaults, chatText, onPlanHandoff: input => handOffPlan(project, id, input),
    onWindows: (report, account, dir) => {
      if (!usage.observe(agent, account, report, dir)) return;
      tellUsage(agent, account);
    },
    // A finished turn that carried no plan headers: one forced read of this chat's folder, then the same notice a header would send.
    onTurnUsage: (account, dir) => {
      void usage.status(agent, { force: true, project, account, dir }).then(() => tellUsage(agent, account), () => {});
    },
    onLedger: info => { void ledger.ingestFile(info).catch(error => console.warn(`사용 기록을 남기지 못했습니다: ${error.message}`)); },
    // `!command` runs in the shell the terminal tab uses, with the terminal's environment (plugin additions), not the agent's API keys.
    shell: () => resolveShell(terminalShell), shellEnv: () => pluginEnv(),
    account: () => accounts('claude', project).then(found => found.from === 'direnv' ? found.dir : '') });
  project.chats.set(id, chat);
  return chat;
}
// A chat that goes on with another tool (chat-cross.js crossOver). Resolves with the chat that is open afterwards.
const crossings = new Map(); // chat id -> the crossing on its way
function crossChat(project, id, { agent, account, why, pick }) {
  const crossing = project.chatOpen(async () => {
    const old = project.chats.get(id);
    if (!old) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
    const cwd = old.projectCwd;
    const next = await crossOver(old, { agent, account, auth: agentKeys.authOf(agent, account), why, pick }, {
      open: tool => openChat(project, id, { cwd, agent: tool }), told: event => chatEventOut(project, id, event),
      sorry: error => { rotation.skip(accountKey(agent, account)); return `${toolName(agent)}의 '${agentKeys.get(agent, account)?.label ?? '삭제된 계정'}' 계정으로 옮기지 못해 원래대로 이어 갑니다. ${error.message ?? ''}`.trim(); }
    });
    // A window showing it reads the whole chat again: whatever arrived on the way belonged to a session it does not show (ChatPane.tsx).
    broadcast(project, { type: 'chat/agent', id, agent: next.agent, state: next.state() }); readWatch.touch('chats');
    return next;
  }).finally(() => crossings.delete(id));
  crossings.set(id, crossing);
  return crossing;
}
// The chats that count against a project's 16: a runner is counted by its orchestrator (orchestration/runners.js), a side chat and a helper by the chat it belongs to (chat-side.js, account-roles.js).
const tabChats = project => [...project.chats.values()].filter(chat => !['runner', 'side', 'helper'].includes(chat.role())).length + project.openingChats;
// Which tool a stored chat runs with, when a window can be wrong about it: one that went on with another tool (chat-cross.js), or one that belongs to a chat of another tool.
const besides = chat => ['side', 'helper'].includes(chat.role?.());
const ownAgent = chat => chat.crossed || besides(chat);
async function storedAgent(project, id) {
  const meta = await readJson(path.join(chatFolder(project.directory, id), 'meta.json'), null).catch(() => null);
  return meta && (meta.tools || meta.side || meta.helper) ? meta.agent ?? 'claude' : undefined;
}
// A side chat that ends with its chat: `forget` drops what was said too. The meta of a dropped one stays behind, so the list of plain CLI conversations knows its session is not one of them.
async function closeSide(project, id, forget) {
  const side = project.chats.get(id); project.chats.delete(id);
  await side?.close();
  if (!forget) return;
  const root = chatFolder(project.directory, id);
  for (const name of await fs.readdir(root).catch(() => [])) if (name !== 'meta.json') await fs.rm(path.join(root, name), { recursive: true, force: true }).catch(() => {});
}
// A stored chat opened again for the agent bus (route `chat/wake`), on everything it had: its own folder, account, model and mode (chat.js reads them back).
async function wakeChat(project, id) {
  return project.chatOpen(async () => {
    if (project.chats.has(id)) return { id };
    const stored = await closedChat({ directory: project.directory, id });
    if (!stored) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
    if (tabChats(project) >= 16) throw fault('CHAT_LIMIT', '프로젝트당 최대 16개 채팅을 지원합니다.');
    const meta = JSON.parse(await fs.readFile(path.join(chatFolder(project.directory, id), 'meta.json'), 'utf8'));
    const cwd = typeof meta.cwd === 'string' && await fs.stat(meta.cwd).then(info => info.isDirectory(), () => false) ? meta.cwd : project.root;
    project.openingChats++;
    try { await openChat(project, id, { cwd, agent: stored.agent, defaults: {} }); } finally { project.openingChats--; }
    broadcast(project, { type: 'plugin/chat', id, agent: stored.agent, cwd, background: true });
    return { id };
  });
}
// 계획서 전달 (chat-plan.js): the chat the user chose for building an approved plan starts on the model they named, in the same folder, with the plan and a digest as its
// first message (`by: 'ade'`: a canned request, not the user's own words). Windows with the project add it as a tab, like a chat a plugin opened.
async function handOffPlan(project, fromId, { text, target }) {
  const source = project.chats.get(fromId);
  if (!source) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
  const open = tabChats(project);
  if (open >= 16) throw fault('CHAT_LIMIT', '프로젝트당 최대 16개 채팅을 지원합니다. 채팅을 닫은 뒤 다시 시도하세요.');
  const account = await startAccount(project, target.agent);
  if (!account) throw fault('API_KEY_MISSING', 'API 키가 등록되어 있지 않습니다. 설정 → AI 툴에서 등록하세요.', 409);
  const here = source.state().cwd, cwd = typeof here === 'string' && here && await fs.stat(here).then(info => info.isDirectory(), () => false) ? here : source.cwd;
  const id = randomUUID();
  project.openingChats++;
  let chat;
  try { chat = await openChat(project, id, { cwd, agent: target.agent, defaults: { permissionMode: handoffMode(target.agent), model: target.model, ...(target.effort && { effort: target.effort }), auth: agentKeys.authOf(target.agent, account), account } }); }
  finally { project.openingChats--; }
  try { await chat.send(text, [], { by: 'ade' }); }
  catch (error) { await chat.close?.().catch(() => {}); project.chats.delete(id); throw error; }
  broadcast(project, { type: 'plugin/chat', id, agent: target.agent, cwd });
  return { id, agent: target.agent };
}
// The pictures of a message, from a chat's composer or the desk's: what may be sent, and the small previews the thread shows (anything malformed is dropped).
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const chatImagesOk = images => images.length <= MAX_CHAT_IMAGES && images.every(image => image && IMAGE_MIMES.includes(image.mime) && typeof image.data === 'string' && image.data.length <= MAX_IMAGE_BASE64 && /^[A-Za-z0-9+/=]+$/.test(image.data));
const chatPreviews = (previews, count) => (Array.isArray(previews) ? previews : []).slice(0, count).filter(url => typeof url === 'string' && url.length <= MAX_PREVIEW_CHARS && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(url));
// "새 작업 보내기" (task-dispatch.js): the chat opens through the same `chat/open` a window uses, in the project opened for it (it joins the recent list
// like any project opened from a window). The windows add its tab without moving to it (`task/changed` `started`).
const startTask = createTaskStarter({
  async open(task) {
    const project = await openProject(task.root, { show: true }), id = randomUUID();
    try { await route('chat/open', { id, agent: task.agent, ...(task.model && { model: task.model }), ...(task.effort && { effort: task.effort }) }, project); }
    catch (error) { if (error.code === 'CHAT_LIMIT') error.message = `${error.message} 채팅을 닫은 뒤 다시 보내세요.`; throw error; }
    const chat = project.chats.get(id);
    if (!chat) throw fault('NOT_FOUND', '채팅을 열지 못했습니다.', 404);
    return { chat, info: { root: project.root, projectId: project.id, chatId: id, agent: chat.agent, cwd: chat.cwd },
      discard: async () => { project.chats.delete(id); await chat.close({ forget: true }); } };
  },
  onLateError: (info, error) => tellTasks({ error: { ...info, message: error?.message || '보내지 못했습니다.' } })
});
// Every desktop window hears it, and the user's devices, without the text of the waiting tasks (`stale`: a device that may read them asks for the list).
function tellTasks({ tasks, ...news }) {
  for (const socket of clients) {
    if (!socket.workspaceContract) send(socket, { type: 'task/changed', ...(tasks && { tasks }), ...news });
    else if (socket.who === DEVICE) send(socket, { type: 'task/changed', ...(tasks && { stale: true }), ...news });
  }
}
// 시작 전 대기열 (task-queue.js): a sent task waits while this many chats work across ADE, every project's, the orchestration mode's and the
// scheduler's alike (a working chat is a working chat: the same `working` status the sidebar shows). A chat a previous server left running in the
// pty-host counts as working until its project opens and the chat is adopted: nothing more is known of it then. The queue starts nothing before
// the server listens (`begin` below); after that every chat state change, a changed setting and a look every 15 s let it start the next one.
async function workingChats() {
  const open = new Set();
  let count = 0;
  for (const project of projects.values()) for (const [id, chat] of project.chats) { open.add(id); if (chat.working()) count++; }
  if (chatProcHost) for (const item of await ptyHost.listProcs().catch(() => [])) if (typeof item.meta?.chatId === 'string' && !open.has(item.meta.chatId)) count++;
  return count;
}
taskQueue = createTaskQueue({ file: path.join(dataRoot, 'task-queue.json'), onChange: (tasks, news) => tellTasks({ tasks, ...news }),
  host: { cap: () => chatConcurrency, working: workingChats, exists: root => fs.stat(root).then(info => info.isDirectory(), () => false), start: startTask } });
const taskTimer = setInterval(() => { taskQueue.poke(); deskHost.tick(); }, 15_000); taskTimer.unref();
// The desk (desk/, docs/DESK.md): one place the user speaks to; each message is sorted to one of their chats and sent there as their own words. Its short
// sorting call runs on the Claude account new chats start with, in a folder of its own, so no project's settings or instructions are read.
const tabOf = (project, id) => { const holds = pane => !pane ? false : Array.isArray(pane.children) ? pane.children.some(holds) : pane.id === id; return (project.state.ui?.paneTabs ?? []).find(tab => holds(tab.pane)); };
// The Providers a new chat of the desk may run on, each on the account new chats start with, and how the usage of that account's plan is read.
async function deskProviders(project) {
  const { missing } = await checkAgents();
  return (await Promise.all(['claude', 'codex', 'grok'].filter(agent => !missing.includes(agent)).map(async agent => {
    const account = project ? await startAccount(project, agent) : agentKeys.defaultId(agent), entry = agentKeys.status().agents[agent]?.accounts.find(item => item.id === account);
    if (!entry || agentKeys.unusable(agent, account)) return null;
    const paid = entry.kind === 'key';
    return { agent, paid, read: async () => paid ? [] : (await orchUsage(agent, account)).windows };
  }))).filter(Boolean);
}
const deskHost = createDeskHost({
  router: createRouter({ spawn() {
    const cwd = path.join(dataRoot, 'desk'); fsSync.mkdirSync(cwd, { recursive: true });
    const env = { ...process.env, ...chatEnv('claude')() }; for (const [name, value] of Object.entries(env)) if (value === undefined) delete env[name];
    const child = spawnAgent('claude', [...chatArgs('claude')(), ...routerArgs()], { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    return { child, kill: () => killAgentTree(child) };
  },
  // Claude could not sort (its plan is used up, or it is not signed in): Codex does, without keeping a process.
  async backup(input) {
    const cwd = path.join(dataRoot, 'desk'); fsSync.mkdirSync(cwd, { recursive: true });
    return (await runBtw({ agent: 'codex', executableArgs: chatArgs('codex')(), env: chatEnv('codex'), prompt: `${ROUTER_PROMPT}\n\n${input}`, cwd, timeoutMs: 30_000 })).answer;
  } }),
  lent: { projects, dataRoot, readJson, writeJson, recent: () => readJson(path.join(dataRoot, 'recent.json'), []).catch(() => []), openProject: root => openProject(root), openChat: (project, input) => route('chat/open', input, project),
    inTab: (project, id) => Boolean(tabOf(project, id)), full: async starting => chatConcurrency > 0 && await workingChats() + starting >= chatConcurrency,
    providers: deskProviders,
    // As the window does (ChatPane.tsx): Claude's own default is in its settings file, only Bypass is named for it.
    startMode: agent => agent !== 'claude' || defaultChatBypass ? defaultChatMode : undefined,
    fresh: chat => chat.setInteractiveUi(interactiveUi), started: info => {
      void showProject({ id: info.projectId, root: info.root }).then(() => tellTasks({ started: info })).catch(error => {
        tellTasks({ error: { ...info, message: error.message } });
      });
    }, validImages: chatImagesOk, validPreviews: chatPreviews,
    tell: counts => { for (const socket of clients) if (!socket.workspaceContract || socket.who === DEVICE) send(socket, { type: 'desk/changed', ...counts }); },
    // What Orchestrator V1 keeps, for the switch to V2 (desk/from-v1.js). Its orchestrators' chats are closed then: their conversations stay.
    v1: () => ({ store: orchStore, runners: orchRunners, queue: orchQueue, rules: orchRules, stopOrchestrators: async () => {
      const home = [...projects.values()].find(project => project.internal);
      if (home) for (const entry of await orchStore.list()) await orchHost.closeChat(home, entry, false).catch(() => {});
    } }) }
});
// 일하는 동안 잠자기 방지: the app holds the PC awake while an agent works in a chat or a terminal or a workflow runs (desktop/src/keep-awake.js).
// Waiting for the user's answer is not work. A look every 10 s is enough: sleep comes after minutes of nobody at the PC.
let awakeTold = false;
function tellAwake() {
  if (!process.send) return;
  const on = keepAwake && (schedExecutor.working() || [...projects.values()].some(project => [...project.chats.values()].some(chat => chat.atWork())
    || [...project.terminals.values()].some(terminal => !terminal.exited && terminal.status.status?.state === 'working')));
  if (on === awakeTold) return;
  awakeTold = on; process.send({ type: 'keep-awake', on });
}
const awakeTimer = setInterval(tellAwake, 10_000); awakeTimer.unref();
// Chats whose agent a previous server left running in the pty-host are opened right away (not when a screen shows them), so their
// output goes on being handled and stored.
async function adoptChats(project) {
  if (!chatProcHost) return;
  for (const item of await ptyHost.listProcs().catch(() => [])) {
    const { chatId, projectId, agent } = item.meta ?? {};
    if (projectId !== project.id || typeof chatId !== 'string' || project.chats.has(chatId) || !['claude', 'codex', 'grok'].includes(agent)) continue;
    await project.chatOpen(() => project.chats.has(chatId) ? null : openChat(project, chatId, { cwd: project.root, agent }))
      .catch(error => console.warn(`채팅 ${chatId}을 이어받지 못했습니다: ${error.message}`));
  }
}
// A change to the saved settings made away from the window (an agent's ade-control, a remote device's orchestration settings): it lands in
// app-state.json and reaches the open windows at once (`settings/changed`, which the window lays over what it holds). `change(current)` -> { settings, changed }.
async function writeSettings(change) {
  const changed = await registryWrite(async () => {
    const state = await readJson(appStateFile, emptyAppState);
    const { settings, changed } = change(state.settings ?? {});
    const next = validateAppState({ ...state, settings });
    await writeJson(appStateFile, next);
    applyAppState(next);
    return changed;
  });
  tellSettings(changed);
  return changed;
}
// Every window hears a changed setting; of the plugins only the remote one does (its devices show the PC's settings, and a device that saved one tells the rest).
function tellSettings(changed) {
  if (!Object.keys(changed).length) return;
  for (const socket of clients) if (!socket.workspaceContract || socket.who === DEVICE) send(socket, { type: 'settings/changed', settings: changed });
}
// ---- the orchestration mode (docs/ORCHESTRATOR.md) ----
// The orchestrators' own chats live in one internal project whose folder is ADE's (`<dataRoot>/orchestration/home`); each chat runs in its own
// empty subfolder. Everything else about an orchestrator is in the store.
// An orchestrator's name is the store's alone; its chat (if open) shows it as its title, so the agent bus and every screen read the same name.
const orchStore = createOrchStore({ root: path.join(dataRoot, 'orchestration'),
  onTitle: entry => { const home = [...projects.values()].find(project => project.internal); home?.chats.get(entry.chatId)?.setName?.(entry.title); } });
async function orchHome() {
  await fs.mkdir(orchStore.homeRoot, { recursive: true, mode: 0o700 });
  return openProject(orchStore.homeRoot, { internal: true });
}
// Every window and remote device hears it (no other plugin's session): the list, a board or what waits on the user changed. `events` are what a
// window may notify about; the remote plugin also turns them into pushes for a phone that is not connected. A remote session gets it through its contract.
function orchChanged(events = []) {
  const message = { type: 'orch/changed', ...(events.length && { events }) };
  for (const socket of clients) if (!socket.workspaceContract || socket.who === DEVICE) send(socket, message);
}
// Orchestrator V1 (docs/ORCHESTRATOR.md "V1 동결"): while the built-in plugin `orchestrator` is off, the mode does nothing here. No orchestrator or runner
// is opened again, nothing is swept, rechecked or run on a timer, `orch/state` says `off` and every other `orch/` request of a window is refused; the data
// stays as it is, and turning the plugin on picks it all up (startOrchestration). Later changes come with the plugin config (configurePlugins).
// The app says it when it starts the server (ADE_ORCHESTRATOR, read below); the verify session's plugins say it with their first config, before the server
// listens. A server with neither (tests, a server run by hand) keeps the mode on, as before.
// Orchestrator V2, the desk, is on exactly while V1 is off (docs/DESK.md): one switch, so the two never work at the same time.
let orchOn = verifyPluginsEnabled ? false : orchestratorEnv !== 'off', orchStarted = false, deskReady = false;
const turnDesk = () => deskHost.setOn(!orchOn).catch(error => console.warn(`오케스트레이터 V2를 전환하지 못했습니다: ${error.message}`));
function setOrchOn(on) {
  const was = orchOn;
  orchOn = on;
  if (on && !orchStarted) startOrchestration();
  // Turned on again: what came due while it was off runs now.
  else if (on && !was) void orchQueue.tick().catch(() => {});
  if (was !== on) orchChanged();
  if (deskReady) void turnDesk();
}
// An orchestrator made before 0.7.0-beta9 started on opus with high effort, the old default. Once, it moves to what the settings name now, unless the
// user picked that model in the settings or changed the chat's own model since (then it is not the old default). `model-moved.json` lists the ones done.
async function moveOffLegacyModel(entry, chat) {
  const file = path.join(dataRoot, 'orchestration', 'model-moved.json'), done = await readJson(file, []).catch(() => []);
  if (!Array.isArray(done) || done.includes(entry.chatId)) return;
  const state = chat.state(), wanted = orchSettings.model;
  if (!orchSettings.modelPicked && wanted.agent === entry.agent && new RegExp(LEGACY_MODEL.model).test(String(state.model ?? '')) && state.effort === LEGACY_MODEL.effort && entry.agent === LEGACY_MODEL.agent)
    await chat.set({ ...(wanted.model && { model: wanted.model }), effort: wanted.effort });
  await writeJson(file, [...done, entry.chatId].slice(-200));
}
const orchAutoName = createAutoName({ store: orchStore, host: { changed: () => orchChanged() } });
const orchHost = {
  settings: () => orchSettings,
  // A chat of a project the window names (orch/promote, orch/detach, the hand-over card).
  projectById: id => projects.get(id),
  chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId),
  // From a remote device: the whole value, exactly as the window would save it (anything else is refused, not quietly changed).
  setSettings: async value => {
    if (value === undefined || !validOrchestrationSettings(value)) throw fault('INVALID_INPUT', '오케스트레이션 설정이 올바르지 않습니다.');
    await writeSettings(current => ({ settings: { ...current, orchestration: value }, changed: { orchestration: value } }));
    orchChanged();
  },
  media: (opened, input) => remoteMedia.read(opened, input),
  // What some chats spent turn by turn (orch/spend: the cost window of the orchestration screen).
  spend: input => ledger.spend(input),
  home: orchHome,
  openChat: (home, entry, defaults = {}) => home.chatOpen(async () => {
    const open = home.chats.get(entry.chatId);
    if (open) return open;
    const cwd = orchStore.homeDir(entry.id);
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
    const account = agentKeys.defaultId(entry.agent);
    if (!account) throw fault('API_KEY_MISSING', 'API 키가 등록되어 있지 않습니다. 설정 → AI 툴에서 등록하세요.', 409);
    // A new orchestrator starts on the model and effort the settings name; an existing one keeps what it runs on (openChatSession applies defaults to a new chat only).
    const { model, effort } = orchSettings.model.agent === entry.agent ? orchSettings.model : { model: '', effort: 'high' };
    const chat = await openChat(home, entry.chatId, { cwd, agent: entry.agent, defaults: { ...defaults, ...(model && { model }), effort, auth: agentKeys.authOf(entry.agent, account), account } });
    await chat.setRole('orchestrator', entry.id);
    chat.setName((await orchStore.get(entry.id))?.title ?? entry.title);
    await moveOffLegacyModel(entry, chat).catch(() => {});
    return chat;
  }),
  closeChat: (home, entry, forget) => home.chatOpen(async () => {
    const chat = home.chats.get(entry.chatId);
    if (!chat) {
      // Not open (archived earlier): the conversation is still on disk.
      if (forget) await fs.rm(path.join(home.directory, 'chat', entry.chatId), { recursive: true, force: true });
      return;
    }
    home.chats.delete(entry.chatId);
    await chat.close({ forget });
  }),
  changed: orchChanged,
  dropRunners: async id => { await orchRunners.drop(id); await orchClaims.dropOrch(id); await orchQueue.dropOrch(id); },
  devFolders: async () => devFolderCandidates({ recent: (await readJson(path.join(dataRoot, 'recent.json'), []).catch(() => [])).map(item => item?.root), exclude: [dataRoot] })
};

// A call of an orchestration tool counts as a chat's own only with that chat's key (orchestration/keys.js); the key goes into the chat's MCP file.
const chatKeys = createChatKeys(path.join(dataRoot, 'orchestration', 'key'));
chatKeys.ready(); setChatKey(chatKeys.sign);
async function orchChat(orchId) {
  const entry = await orchStore.get(orchId);
  if (!entry || entry.archivedAt) throw fault('NOT_FOUND', '오케스트레이터를 찾을 수 없습니다.', 404);
  const home = await orchHome();
  return home.chats.get(entry.chatId) ?? orchHost.openChat(home, entry);
}
const orchMember = (projectId, chatId) => { const chat = projects.get(projectId)?.chats.get(chatId), role = chat?.role?.() ?? ''; return role && !besides(chat) ? { role, orchId: chat.orch() } : null; };
const orchGroupChat = async orchId => { const entry = await orchStore.get(orchId), home = [...projects.values()].find(project => project.internal); return home?.chats.get(entry?.chatId); };
const orchGroup = createGroup({ store: orchStore, host: {
  chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId),
  ownState: async orchId => (await orchGroupChat(orchId))?.state(),
  publish: async (orchId, view) => (await orchGroupChat(orchId))?.setGroup(view)
} });
const orchRunners = createRunners({ store: orchStore, launch: 'background', host: {
  settings: () => orchSettings,
  project: root => openProject(root, { headless: true }),
  // A runner for work that belongs to no project works here (runner_start project "scratch").
  scratch: async orchId => { const folder = path.join(orchStore.root, 'scratch', orchId); await fs.mkdir(folder, { recursive: true, mode: 0o700 }); return folder; },
  projectById: id => projects.get(id),
  // A runner's chat: not counted against the project's own 16 chats, opened once.
  openChat: (project, chatId, options) => project.chatOpen(async () => project.chats.get(chatId) ?? openChat(project, chatId, options)),
  chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId),
  closeChat: (project, chatId, { forget = false } = {}) => project.chatOpen(async () => {
    const chat = project.chats.get(chatId);
    if (chat) { project.chats.delete(chatId); await chat.close({ forget }); }
    else if (forget) await fs.rm(path.join(project.directory, 'chat', chatId), { recursive: true, force: true });
    // A project only runners held open is let go with its last chat.
    if (project.headless && !project.chats.size && !project.terminals.size) await closeProject(project, { force: true }).catch(() => {});
  }),
  orchestratorChat: orchChat,
  accounts: () => agentKeys.status().agents,
  allowedAccount: (agent, id) => accountAllowed(orchSettings, agent, id) && !(id !== undefined && agentKeys.unusable(agent, id)),
  account: async (agent, id) => {
    if (id !== undefined && (typeof id !== 'string' || !agentKeys.get(agent, id))) throw fault('NOT_FOUND', `There is no ${agent} account "${id}".`, 404);
    // The user's list of logins and providers runners may use (Settings, Orchestration mode): an empty list allows all.
    if (!accountAllowed(orchSettings, agent, id)) throw fault('ACCOUNT_NOT_ALLOWED', id === undefined ? `The user does not allow runners on ${agent}. Use usage to see what is allowed.` : `The user does not allow runners on the ${agent} account "${id}". Use usage to see what is allowed.`, 409);
    if (id !== undefined && agentKeys.unusable(agent, id)) throw fault('ACCOUNT_NOT_ALLOWED', `The ${agent} account "${id}" cannot run on this PC: ${agentKeys.unusable(agent, id)} Use usage to see what can.`, 409);
    const account = id ?? [agentKeys.defaultId(agent), ...(agentKeys.status().agents[agent]?.accounts ?? []).map(item => item.id)].find(item => item && accountAllowed(orchSettings, agent, item) && !agentKeys.unusable(agent, item));
    if (!account) throw fault('API_KEY_MISSING', `No ${agent} account is set up in ADE (Settings, AI tools).`, 409);
    return { account, auth: agentKeys.authOf(agent, account) };
  },
  events: async (projectId, chatId) => {
    if (!/^[\w-]{1,128}$/.test(projectId) || !/^[\w-]{1,128}$/.test(chatId)) return [];
    const text = await fs.readFile(path.join(dataRoot, projectId, 'chat', chatId, 'events.jsonl'), 'utf8').catch(() => '');
    return text.split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  },
  git: sharedGitState,
  message: busMessage,
  standingRules: () => orchRules.standing(),
  changed: orchChanged,
  waiting: orchId => orchInbox.waiting(orchId),
  retired: (orchId, runnerId) => orchInbox.dropRunner(orchId, runnerId),
  // An ended runner's own worktree (orchestration/lifecycle.js). A runner whose chat never had one is answered from its folder, without opening the project.
  tidy: async runner => {
    if (!/^[\w-]{1,128}$/.test(runner.projectId ?? '') || !/^[\w-]{1,128}$/.test(runner.chatId ?? '')) return { none: true };
    if (!(await fs.stat(path.join(dataRoot, runner.projectId, 'chat', runner.chatId, 'worktree.json')).then(() => true, () => false))) return { none: true };
    const project = projects.get(runner.projectId) ?? await openProject(runner.root, { headless: true });
    try {
      return await tidyChatWorktree(project, runner.chatId, {
        open: () => project.chatOpen(async () => project.chats.get(runner.chatId) ?? openChat(project, runner.chatId, { cwd: runner.cwd, agent: runner.agent, defaults: {} })),
        close: async () => { const chat = project.chats.get(runner.chatId); if (chat) { project.chats.delete(runner.chatId); await chat.close({ forget: false }); } },
      });
    } finally {
      // A project only this look opened is let go again.
      if (project.headless && !project.chats.size && !project.terminals.size) await closeProject(project, { force: true }).catch(() => {});
    }
  },
  queuedFor: async orchId => (await orchQueue.board(orchId)).filter(job => job.tool === 'runner_send' && job.status === 'waiting').map(job => job.target),
  prefs: root => orchNotes.prefs(root),
  excerpt: root => orchNotes.excerpt(root),
  notesText: async root => (await orchNotes.get(root)).notes,
  grant: (orchId, root) => orchAccess.grant(orchId, root),
  released: (orchId, runnerId) => orchClaims.dropRunner(orchId, runnerId),
  claimCount: (orchId, runnerId) => orchClaims.count(orchId, runnerId),
  allow: (orchId, account) => orchLimits.allow(orchId, account),
  // The folders an orchestrator may use, for its runners' write guard: its projects and, with automatic access, the dev folders.
  reach: async orchId => { const scope = await scopeOf({ settings: orchSettings, config: await orchStore.config(orchId) }); return [...scope.projects, ...scope.devFolders]; },
  headOf: root => taskHead(root),
  findTask: (orchId, token) => orchLedger.usable(orchId, token),
  addSteps: (orchId, taskId, list, owner) => orchLedger.addSteps(orchId, taskId, list, owner),
  linkTask: (orchId, taskId, runnerId, options) => orchLedger.link(orchId, taskId, runnerId, options),
  createTask: (orchId, args, options) => orchLedger.upsert(orchId, args, options),
  stepsText: (orchId, taskId) => orchLedger.stepsText(orchId, taskId),
  ledgerView: async orchId => ({ ...await orchLedger.view(orchId), rules: orchRules.brief() }),
  // A start that found every runner place taken waits in the queue, and runs when a place comes free.
  enqueue: (orchId, job) => orchQueue.waitForSlot(orchId, job),
  slotFreed: orchId => orchQueue.slotFreed(orchId),
  // A runner's last words as its task's report when it made none (orchestration/runners.js).
  lastWords: (orchId, runner, text) => orchReports.auto(orchId, { taskId: runner.taskId, title: runner.title, by: { kind: 'runner', id: runner.id, title: runner.title }, text, runner: runner.id }),
  // Pictures a runner showed only in its chat go into its task's report, so the board and the decision's card hold them (reports.js chatMedia).
  chatPictures: (orchId, runner, text) => orchReports.chatMedia(orchId, runner, text)
} });
// The board's contents (orchestration/ledger.js): tasks with their steps, what runners report, decisions.
const orchLedger = createLedger({ store: orchStore, host: { noted: async (orchId, taskId) => orchRunners.words.bind(orchId, [taskId], await orchRunners.words.now(orchId)), pictures: (orchId, taskId) => orchReports.pictures(orchId, taskId),keepMs: async orchId => effective(orchSettings, await orchStore.config(orchId)).tasks.keepDays * 86_400_000, dropReports: (orchId, ids) => orchReports.drop(orchId, ids), runners: orchId => orchRunners.brief(orchId), changed: (...args) => { orchChanged(...args); orchRunners.soon(); }, released: (orchId, runnerId) => orchClaims.dropRunner(orchId, runnerId),
  // The amendments held for a runner are read in the result of its task_step (orchestration/mailbox.js).
  mail: caller => orchRunners.mailAtStep(caller),
  // What a finished session adds to its topic (orchestration/topics.js).
  closeout: (caller, input, options) => orchRunners.closeout(caller, input, options),
  topicOutcome: (orchId, topicId, line) => orchRunners.topics.outcome(orchId, topicId, line),
  // A task's reason to wait changed: its card for the user and its recheck follow (orchestration/blocked.js).
  blocked: (orchId, taskId, before, extra) => orchBlocked.sync(orchId, taskId, before, extra),
  unmoved: (orchId, taskId) => orchBlocked.unmoved(orchId, taskId),
  // The commits a runner made for its task, from its own folder (its worktree, or the project folder); diffs are read from the project folder later.
  markOf: async ({ projectId, chatId }, since) => {
    const project = projects.get(projectId), state = project?.chats.get(chatId)?.state(), folder = state?.worktreeInfo?.path || state?.cwd;
    const mark = project && folder ? await taskMark(folder, since) : null;
    return mark && { ...mark, root: project.root };
  },
  // The projects an orchestrator works in (its own list and where its runners are), each with its worktree rule and the size of its notes, and the claims there.
  places: async (orchId, runners) => {
    const config = await orchStore.config(orchId), roots = [...new Set([...config.projects, ...runners.filter(item => item.state !== 'archived').map(item => item.root)])];
    return { projects: await Promise.all(roots.map(async root => ({ root, listed: config.projects.includes(root), worktree: (await orchNotes.prefs(root)).worktree, notes: await orchNotes.size(root) }))), claims: await orchClaims.board(orchId, roots) };
  },
  // The spending rules that hold right now, and the work that was put off.
  spending: async orchId => ({ stops: (await orchLimits.view(orchId)).stops, queue: await orchQueue.board(orchId) }),
  // What the context work costs and saves (orchestration/stats.js): on the board unless the context rules are off.
  efficiency: async orchId => orchSettings.contextMode === 'off' ? {} : { efficiency: await orchRunners.efficiency(orchId).catch(() => undefined) },
  // The topics' names (orchestration/topics.js), for the board's cards.
  topicNames: orchId => orchRunners.topics.list(orchId) } });
// The user's standing rules for every orchestrator (orchestration/rules.js): only the user changes them; an orchestrator proposes, the user applies from a card.
// Every orchestrator's prompt starts with them (chat-prompt.js), as they are when its chat starts.
const orchRules = createRules({ file: path.join(dataRoot, 'orchestration', 'rules.json'), changed: () => { orchChanged(); void orchRunners.rulesChanged().catch(() => {}); } });
setStandingRules(() => orchRules.text());
// What waits on the user (orchestration/inbox.js): the runners' approvals and the questions asked with ask_user.
const orchInbox = createInbox({ store: orchStore, host: {
  pictures: (orchId, taskId) => orchReports.pictures(orchId, taskId),
  rules: orchRules,
  chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId),
  orchestratorChat: orchChat,
  runnerChat: (orchId, runnerId) => orchRunners.chatOf(orchId, runnerId),
  member: orchMember,
  grant: (orchId, root) => orchAccess.grant(orchId, root),
  openChats: () => [...projects.values()].filter(project => !project.internal && !project.headless).flatMap(project => [...project.chats.values()].map(chat => ({ projectId: project.id, root: project.root, chat }))),
  adopt: (orchId, ask) => orchRoute('orch/promote', { projectId: ask.projectId, chatId: ask.chatId, orchId }),
  settled: (orchId, ask) => orchBlocked.settled(orchId, ask),
  changed: orchChanged
} });
// Where an orchestrator may work (orchestration/access.js): finding projects, adding one, asking the user for one.
const orchAccess = createAccess({ store: orchStore, host: {
  settings: () => orchSettings,
  known: knownProjectRoots,
  reserved: () => [dataRoot],
  ask: (orchId, request) => orchInbox.request(orchId, request),
  about: async root => ({ worktree: (await orchNotes.prefs(root)).worktree, notes: await orchNotes.size(root) }),
  changed: orchChanged
} });
// What ADE keeps about a project for the runners (orchestration/notes.js): its notes and whether runners there get their own worktree.
const orchNotes = createNotes({ root: path.join(dataRoot, 'orchestration', 'projects'), store: orchStore, host: { folder: (orchId, requested) => orchAccess.folder(orchId, requested), changed: orchChanged } });
// Who edits what (orchestration/claims.js): the claim table, and what a turn changed where it should not have.
const orchClaims = createClaims({ root: path.join(dataRoot, 'orchestration'), store: orchStore, host: {
  chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId),
  member: orchMember,
  // A runner's own places: its project, the folder it works in now (a worktree ADE made lies in the project's data folder), its extra folders.
  allowed: async (orchId, runner, folder) => {
    const project = projects.get(runner.projectId), state = project?.chats.get(runner.chatId)?.state();
    return withinScope(folder, { settings: orchSettings, config: await orchStore.config(orchId) }, [runner.root, runner.cwd, state?.worktreeInfo?.path, ...(state?.addDirs ?? []), ...(project ? [path.join(project.directory, 'worktrees')] : [])].filter(Boolean));
  },
  note: (orchId, key, line) => orchRunners.waker.note(orchId, key, line),
  changed: orchChanged
} });
// What an orchestrator answered in words only goes on the board as a finished task with one report (orchestration/autopost.js).
const orchAutopost = createAutopost({ host: { chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId), member: orchMember, createTask: (orchId, args, options) => orchLedger.upsert(orchId, args, options), reports: { auto: (orchId, args) => orchReports.auto(orchId, args) } } });
// Pages an orchestrator or a runner published (claude.ai artifacts) go on their task, so the board shows them (orchestration/artifacts.js).
const orchArtifacts = createArtifacts({ store: orchStore, host: { chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId), member: orchMember, createTask: (orchId, args, options) => orchLedger.upsert(orchId, args, options), changed: () => orchChanged() } });
// The ports that are ADE's own: its server and the servers its plugins give the agents. A report may not frame them as "an app of the project".
const adePorts = () => [Number(new URL(origin).port || 80), ...[...JSON.stringify(agentMcpServerList()).matchAll(/(?:127\.0\.0\.1|localhost):(\d{2,5})/g)].map(match => Number(match[1]))];
// What a task produced, as blocks the user looks at (orchestration/reports.js). A block's files are read with the refusals of a chat's own media.
const orchReports = createReports({ store: orchStore, host: {
  chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId),
  media: (place, wanted) => openChatMedia({ cwd: place.cwd, mediaDir: place.mediaDir, state: () => ({ cwd: place.activeCwd }) }, wanted),
  file: async (cwd, wanted) => {
    const workspace = new LocalWorkspace(cwd), target = await workspace.resolve(wanted).catch(() => { throw fault('INVALID_INPUT', 'The file must be inside the working folder.'); });
    return { target, rel: path.relative(workspace.root, target) };
  },
  git: (cwd, args) => new Promise(resolve => execFile('git', ['-C', cwd, ...args], { windowsHide: true, timeout: 8000, maxBuffer: 4 << 20 }, (error, stdout) => resolve(error ? null : stdout))),
  reserved: adePorts,
  changed: orchChanged
} });
// What an orchestrator and its runners may spend (orchestration/limits.js): credit per account, the orchestrator's own rules, the `usage` tool.
const orchUsage = (agent, account, { force = false } = {}) => verifyUsage?.(agent) ?? usage.status(agent, { force, account });
const orchLimits = createLimits({ store: orchStore, host: {
  settings: () => orchSettings,
  accounts: () => agentKeys.status().agents,
  allowedAccount: (agent, id) => accountAllowed(orchSettings, agent, id) && !(id !== undefined && agentKeys.unusable(agent, id)),
  usage: orchUsage,
  chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId),
  orchestratorCost: async orchId => { const entry = await orchStore.get(orchId), home = [...projects.values()].find(project => project.internal); return Number(home?.chats.get(entry?.chatId)?.state().costUsd) || 0; },
  note: (orchId, key, line) => orchRunners.waker.note(orchId, key, line),
  changed: orchChanged
} });
// Work an orchestrator put off (orchestration/queue.js): it runs at its time whether or not that chat is awake, and after a restart when its time has passed.
const orchQueue = createQueue({ root: path.join(dataRoot, 'orchestration'), store: orchStore, host: {
  paused: () => !orchOn,
  run: (orchId, tool, args, options) => tool === 'task_recheck' ? orchBlocked.recheck(orchId, args) : tool === 'runner_start' ? orchRunners.start(orchId, args, options) : orchRunners.send(orchId, args, options),
  said: orchId => orchRunners.words.now(orchId),
  rechecked: (orchId, taskId) => orchBlocked.rechecked(orchId, taskId),
  check: (orchId, tool, args) => orchRunners.precheck(orchId, tool, args),
  usage: orchUsage,
  defaultAccount: agent => agentKeys.defaultId(agent),
  note: (orchId, key, line) => orchRunners.waker.note(orchId, key, line),
  fold: (orchId, fromTask, intoTask) => orchLedger.fold(orchId, fromTask, intoTask),
  changed: orchChanged
} });
// Why a task waits and what follows (orchestration/blocked.js): the user's card, the recheck in the queue, the task nobody looks at.
const orchBlocked = createBlocked({ store: orchStore, inbox: orchInbox, queue: orchQueue, host: {
  stopped: async orchId => (await orchLimits.view(orchId)).stops.some(stop => stop.scope === 'all'),
  note: (orchId, key, line) => orchRunners.waker.note(orchId, key, line),
  busy: orchId => orchRunners.busy(orchId),
  orchBusy: async orchId => ['working', 'attention'].includes((await orchGroupChat(orchId))?.state().status),
  changed: orchChanged
} });
const orchRoute = createOrchRoutes({ store: orchStore, host: orchHost, inbox: orchInbox, ledger: orchLedger, runners: orchRunners, reports: orchReports, notes: orchNotes, claims: orchClaims, queue: orchQueue, limits: orchLimits, rules: orchRules, blocked: orchBlocked });
// ---- the scheduler (docs/SCHEDULER.md) ----
// Workflows the user runs from buttons, on a schedule, on an issue's events, or through an agent's MCP tool; and the issue DBs they read and write.
const schedStore = createSchedulerStore({ root: path.join(dataRoot, 'scheduler'), retention: schedRetention, onBackup: target => console.warn(`예전 스케줄러 데이터를 ${target}로 옮겼습니다.`) });
// Every window and remote device hears it; `events` (a run that ended) are what a remote plugin turns into a push for a phone that is not connected.
// An installed plugin on API v4 hears it too, as its contract shapes it (which workflow changed, never the run's notices).
function schedChanged(event = {}) {
  const message = { type: 'sched/changed', ...event };
  for (const socket of clients) if (!socket.workspaceContract || socket.who === DEVICE || (socket.apiVersion >= 4 && socket.apiVersion < 6)) send(socket, message);
  // A plugin of API v6 (its process, and its pages through the windows) hears only of what it declared.
  if (!pluginGrants.size || (!event.workflowId && !event.db)) return;
  void (async () => {
    const workflow = event.workflowId ? await schedStore.get(event.workflowId).catch(() => null) : null;
    const db = event.db ? await schedIssues.db(event.db).catch(() => null) : null;
    const sees = grant => Boolean(grant) && ((workflow && grant.workflows.some(name => name === workflow.id || name === workflow.name)) || (db && grant.dbs.some(name => name === db.id || name === db.name))
      || (event.removed && event.workflowId && grant.workflows.includes(event.workflowId)));
    const value = { ...(event.workflowId && { workflowId: event.workflowId }), ...(event.db && { db: event.db }), ...(event.issueId && { issueId: event.issueId }), ...(event.removed && { removed: true }) };
    for (const socket of clients) if (socket.workspaceContract && socket.apiVersion >= 6 && socket.who !== DEVICE && sees(pluginGrants.get(socket.plugin))) send(socket, message);
    for (const id of new Set([...pluginPages.list(), ...pluginPanels.list()].map(item => item.id))) if (sees(pluginGrants.get(id))) tellScreens({ type: 'plugin/page', plugin: id, op: 'changed', value });
  })();
}
// An OS notification on this PC (the app shows it), and the same news for a phone.
const NOTICE_KIND = { done: 'done', attention: 'needs', on: 'on', off: 'off' };
function sendSchedNotice(notice) {
  const title = String(notice.title ?? '').slice(0, 120), body = String(notice.body ?? '').slice(0, 200);
  if (process.connected) process.send({ type: 'notify', title, body }, () => {});
  schedChanged({ workflowId: notice.workflowId, events: [{ kind: NOTICE_KIND[notice.status] ?? 'failed', title, body, ...(notice.runId && { runId: notice.runId }) }] });
}
// The quiet hours (scheduler/quiet.js, setting `schedQuiet`) hold a notice; the windows still hear that something changed.
const schedQuiet = createQuiet({ send: sendSchedNotice });
function schedNotify(notice) {
  if (schedQuiet.notify(notice)) schedChanged({ workflowId: notice.workflowId });
}
// A terminal tab for a shell node that runs "in a terminal": in its project's window, else the window's active project. The script is the terminal's own
// program, so the tab ends when the script does.
async function schedTerminal({ root, cwd, file, args, env, title, front = false }) {
  const project = root ? await openProject(root) : projects.get(activeProjectId);
  if (!project || project.internal || project.headless) throw fault('NO_WINDOW', '터미널을 열 프로젝트가 없습니다. 프로젝트를 연 뒤 다시 실행하세요.', 409);
  if (project.terminals.size + project.openingTerminals >= 32) throw fault('TERMINAL_LIMIT', '프로젝트당 최대 32개 터미널을 지원합니다.');
  const id = randomUUID();
  const native = await project.runtime.terminal.open({ shell: file, cwd, args, env: { ConEmuANSI: 'ON', WT_SESSION: '', TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'MoonerADE', ...env }, meta: { projectId: project.id, id, cwd, startedAt: Date.now() } });
  registerTerminal(project, id, native, cwd);
  broadcast(project, { type: 'sched/terminal', id, cwd, title, background: !front });
  return { projectId: project.id, id, pid: native.pid, onData: callback => native.onData(callback), onExit: callback => native.onExit(callback), close: () => native.close() };
}
// One MCP tool call of an `ade` node, over the same HTTP endpoint a chat's agent uses. The built-in ADE control and agent bus plugins learn the
// caller is a running step from `sched/caller` (its id is signed like a chat's); a plugin's own server is reached through the gateway.
async function schedCallTool({ server, tool, args, workflow, node, caller }) {
  const root = workflow.scope.type === 'project' ? workflow.scope.root : node?.project ?? '';
  const project = root ? await openProject(root) : projects.get(activeProjectId);
  if (!project || project.internal) throw fault('NO_WINDOW', '도구를 실행할 프로젝트 창이 없습니다. 프로젝트를 연 뒤 다시 실행하세요.', 409);
  const found = await schedServerOf(project, caller, server);
  if (!found) throw fault('NOT_FOUND', `MCP 서버 ${server}${josa(server, '이/가')} 켜져 있지 않습니다.`, 404);
  if (!found.userHttp && !mcpHttpServer(found)) throw fault('CHAT_UNSUPPORTED', `MCP 서버 ${server}${josa(server, '은/는')} 스케줄러에서 부를 수 없습니다.`, 409);
  const mcp = schedMcp(found, 15 * 60_000);
  await mcp.open();
  return mcp.request('tools/call', { name: tool, arguments: args ?? {} });
}
// One MCP server over HTTP, as a step reaches it (scheduler/mcp-http.js: JSON or SSE replies, the server's session).
function schedMcp(found, timeoutMs) {
  const target = found.userHttp ?? mcpHttpServer(found), headers = found.userHttp ? found.userHttp.headers : mcpHttpHeaders(found);
  return mcpConnection({ url: target.url, headers, timeoutMs, clientVersion: appVersion,
    fail: (message, raw) => fault('TOOL_FAILED', raw ? message : `MCP 서버 ${found.name}${josa(found.name, '이/가')} ${message}`, 502) });
}
// The servers a step reaches in a project's window: ADE's plugins (reached through the gateway), then the user's own HTTP servers from the Claude config
// (scheduler/user-mcp.js: onestore and the like, which a chat's agent loads itself). A plugin of the same name wins.
async function schedServers(project, caller) {
  const ade = chatMcpServers({ chatId: caller, projectId: project.id, agent: 'scheduler', cwd: project.root });
  const own = await readUserMcpServers({ stateFile: claudeStateFile(path.join(os.homedir(), '.claude')), root: project.root }).catch(() => new Map());
  return [...ade, ...[...own.values()].filter(item => !ade.some(other => other.name === item.name))];
}
const schedServerOf = async (project, caller, name) => (await schedServers(project, caller)).find(item => item.name === name);
// The tools a step can call in a project's window (the step editor's lists): each MCP server a step reaches, with its tools and their arguments.
// A server that does not answer in time is left out.
async function schedTools({ root }) {
  const project = root ? await openProject(root) : projects.get(activeProjectId);
  if (!project || project.internal) return [];
  const servers = (await schedServers(project, 'sched-tools')).filter(item => item.userHttp || mcpHttpServer(item));
  const lists = await Promise.all(servers.map(async found => {
    try {
      const mcp = schedMcp(found, found.userHttp ? 10_000 : 5000);
      await mcp.open();
      const tools = (await mcp.request('tools/list', {}))?.tools ?? [];
      const disabled = new Set(found.disabledTools ?? []);
      return { server: found.name, tools: tools.filter(item => typeof item?.name === 'string' && !disabled.has(item.name)).slice(0, 200)
        .map(item => ({ name: item.name, description: String(item.description ?? '').slice(0, 400), input: item.inputSchema && typeof item.inputSchema === 'object' ? item.inputSchema : {} })) };
    } catch { return null; }
  }));
  return lists.filter(Boolean);
}
const schedReaders = new Map();
const readingSchedulerChat = (projectId, chatId) => schedReaders.has(projectId + '\0' + chatId);
const schedExecutor = createExecutor({ store: schedStore, host: {
  reading: readingSchedulerChat,
  home: () => os.homedir(),
  shell: id => {
    if (!id) return resolveShell(terminalShell);
    const shell = namedShell(id);
    if (!shell) throw fault('NOT_FOUND', `이 컴퓨터에 ${id} 셸이 없어요.`, 404);
    return shell;
  },
  env: () => ({ ...process.env, ...pluginEnv() }),
  // Processes shell nodes leave running are in the pty-host so a server restart (an update, a dev reload) does not end them; the app's quit does (shutdown).
  spawnProc: (file, args, options) => chatProcHost && !ptyHostLost ? ptyHost.spawnProc(file, args, options) : null,
  attachProc: key => ptyHost && !ptyHostLost ? ptyHost.attachProc(key, 0) : Promise.reject(new Error('pty-host disconnected')),
  listProcs: () => ptyHost && !ptyHostLost ? ptyHost.listProcs() : [],
  terminal: schedTerminal,
  tools: schedTools,
  chatProject: root => openProject(root, { headless: true }),
  openChat: (project, chatId, options) => project.chatOpen(async () => project.chats.get(chatId) ?? openChat(project, chatId, options)),
  chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId),
  closeChat: (project, chatId) => project.chatOpen(async () => {
    if (readingSchedulerChat(project.id, chatId)) return;
    const chat = project.chats.get(chatId);
    if (chat) { project.chats.delete(chatId); await chat.close(); }
    if (project.headless && !project.chats.size && !project.terminals.size) await closeProject(project, { force: true }).catch(() => {});
  }),
  account: async (agent, id) => {
    if (id !== undefined && !agentKeys.get(agent, id)) throw fault('NOT_FOUND', `${agent} 계정 "${id}"을(를) 찾을 수 없습니다.`, 404);
    const account = id ?? agentKeys.defaultId(agent);
    if (!account) throw fault('API_KEY_MISSING', `${agent} 계정이 없습니다. 설정 → AI 툴에서 등록하세요.`, 409);
    return { account, auth: agentKeys.authOf(agent, account) };
  },
  callTool: schedCallTool,
  notify: schedNotify,
  changed: schedChanged
} });
// Schedules start once the runs a previous server left are taken back (below).
const schedEngine = createEngine({ store: schedStore, executor: schedExecutor, host: { changed: schedChanged, notify: schedNotify, log: message => console.warn(`스케줄러: ${message}`) } });
// Pages of artifacts opened on a server of their own (scheduler/site.js); they end with their window, or here.
const schedSites = createSiteServer();
// Issue DBs (scheduler/issues.js): their issues are read and written by workflow nodes, and an issue event may start a workflow.
const schedIssues = createIssues({ root: path.join(dataRoot, 'scheduler'), store: schedStore, executor: schedExecutor, host: { changed: schedChanged } });
schedExecutor.extend(schedIssues.extension);
// Drafts on issues (scheduler/drafts.js): a person runs a Teams or Jira one, a mail one is copied into Outlook's Drafts and never sent from here.
const schedDrafts = createDrafts({ issues: schedIssues, callTool: ({ server, tool, args }) => schedCallTool({ server, tool, args, workflow: { scope: { type: 'global' } }, caller: 'sched-drafts' }) });
schedIssues.useDrafts(schedDrafts.route);
schedExecutor.extend({ actions: schedDrafts.actions });
// A scheduler run's chat read in the scheduler's own page (sched/chat/view): the chat's project is opened without a window, and a chat only this look
// opened is let go when the last reader is done. A chat the run has open stays, and so does one at work: closing a chat ends the AI answering in it.
const schedChatKey = chat => `${chat.projectId}\0${chat.chatId}`;
const schedChatReading = {
  async chatView(chat) {
    const project = projects.get(chat.projectId) ?? await openProject(chat.root, { headless: true }), key = schedChatKey(chat), reading = schedReaders.get(key);
    const open = project.chats.get(chat.chatId);
    if (reading) reading.count++; else schedReaders.set(key, { count: 1, owned: !open || Boolean(open.state().idleCompact?.scheduler) });
    await open?.forceSchedulerCompact();
    return { projectId: project.id, chatId: chat.chatId };
  },
  async chatRest(chat, { running = false } = {}) {
    const key = schedChatKey(chat), reading = schedReaders.get(key);
    if (!reading || --reading.count > 0) return {};
    schedReaders.delete(key);
    const project = projects.get(chat.projectId), open = project?.chats.get(chat.chatId);
    if (project && open && reading.owned && !running && open.agent === 'claude') {
      schedExecutor.watchCompact(project, chat.chatId);
      return {};
    }
    if (!project || !open || !reading.owned || running || ['working', 'attention'].includes(open.state().status)) return {};
    await project.chatOpen(async () => {
      if (project.chats.get(chat.chatId) === open) { project.chats.delete(chat.chatId); await open.close(); }
      if (project.headless && !project.chats.size && !project.terminals.size) await closeProject(project, { force: true }).catch(() => {});
    });
    return {};
  }
};
const schedRoute = createSchedRoutes({ store: schedStore, executor: schedExecutor, engine: schedEngine, site: schedSites, issues: schedIssues, host: { shell: () => resolveShell(terminalShell), changed: schedChanged, tools: schedTools, chatArtifacts: chatArtifactsOf, ...schedChatReading } });
// A runner that works without any output is reported to its orchestrator (runners.js tick), and the spending rules are looked at again (limits.js tick:
// only for orchestrators with live runners or a stop). The queue keeps its own timer.
// None of them while Orchestrator V1 is off (setOrchOn).
setInterval(() => { if (!orchOn) return; if (orchRunners.live()) void orchRunners.tick().catch(() => {}); void orchRunners.thinSessions().catch(() => {}); void orchLimits.tick().catch(() => {}); }, 60_000).unref();
setInterval(() => { if (orchOn) void orchRunners.sweep().catch(() => {}); }, 3_600_000).unref(); // parked runners past their keep time are retired
setInterval(() => { if (orchOn) void orchLedger.sweep().catch(() => {}); }, 3_600_000).unref(); // closed tasks past their keep time (tasks.keepDays) are removed for good
setInterval(() => { if (orchOn) void orchBlocked.sweep().catch(() => {}); }, NEGLECT.everyMs).unref(); // a task that waits with no reason, or is open with nobody on it, is marked and told to its orchestrator

// A chat is busy while it answers, waits for an approval or still runs a background subagent.
const chatBusy = chat => chat.busy();
// Releases everything a project holds. Without `force`, live terminals make it refuse so work is not killed by accident.
// `detach` (server shutdown) leaves pty-host terminals running for the next server instead of killing them.
// `keepChats` (default: with `detach`) leaves hosted chat agents running too; a plain quit ends them.
function closeProject(project, { force = false, detach = false, keepChats = detach, keepRunners = false, hide = false } = {}) {
  return opening(project.id)(async () => {
    if (projects.get(project.id) !== project) return;
    const liveTerminals = [...project.terminals.values()].filter(terminal => !terminal.exited).length;
    if (!force && liveTerminals) throw fault('PROJECT_BUSY', `실행 중인 터미널 ${liveTerminals}개가 있습니다.`, 409);
    // `keepRunners` (the user closes the project): runners go on working in it, so only what the window opened is closed and the project stays
    // open without a window (headless) until its last runner is parked.
    const runners = keepRunners ? [...project.chats.entries()].filter(([, chat]) => chat.role() === 'runner') : [];
    const busyChats = [...project.chats.values()].filter(chat => chatBusy(chat) && !(runners.length && chat.role() === 'runner')).length;
    if (!force && busyChats) throw fault('PROJECT_BUSY', `응답 중이거나 백그라운드 작업이 있는 채팅 ${busyChats}개가 있습니다.`, 409);
    if (runners.length) {
      for (const socket of clients) socket.projects.delete(project.id);
      project.watcher?.close(); project.watcher = null; closeGitWatch(project); project.headless = true;
      for (const terminal of project.terminals.values()) terminal.native.close();
      project.terminals.clear();
      for (const [id, chat] of [...project.chats]) if (chat.role() !== 'runner') { project.chats.delete(id); await chat.close(); }
      await project.save();
      if (hide) await hideProject(project.id);
      return;
    }
    projects.delete(project.id);
    for (const socket of clients) socket.projects.delete(project.id);
    project.watcher?.close(); closeGitWatch(project);
    for (const terminal of project.terminals.values()) detach ? terminal.native.detach() : terminal.native.close();
    project.terminals.clear();
    // Chats keep their transcript and Claude session id on disk; closing only ends the child, and the next message resumes it.
    // Detaching leaves a child that runs in the pty-host to the next server, with what it was doing.
    await Promise.all([...project.chats.values()].map(chat => keepChats ? chat.detach() : chat.close()));
    project.chats.clear();
    await project.save();
    await fs.unlink(project.lockFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (hide) await hideProject(project.id);
  });
}
// What git's own writes touch: the .git folder (index, HEAD and packed-refs are replaced by renaming a lock file), index (add, reset),
// HEAD, logs/HEAD (every commit, checkout, merge, reset) and FETCH_HEAD. A linked worktree (or submodule) has a `.git` file pointing at its own
// git folder, where index, HEAD and logs/HEAD live, while FETCH_HEAD stays in the shared one (`commondir`). null when there is no `.git` here (a subfolder).
const GIT_STAMP = ['index', 'HEAD', path.join('logs', 'HEAD')];
async function gitFolders(root) {
  const dot = path.join(root, '.git'), entry = await fs.stat(dot).catch(() => null);
  if (entry?.isDirectory()) return { dir: dot, common: dot, folder: entry };
  if (!entry?.isFile()) return null;
  const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(await fs.readFile(dot, 'utf8').catch(() => ''))?.[1];
  if (!pointer) return null;
  const dir = path.resolve(root, pointer), folder = await fs.stat(dir).catch(() => null);
  if (!folder?.isDirectory()) return null;
  const shared = (await fs.readFile(path.join(dir, 'commondir'), 'utf8').catch(() => '')).trim();
  return { dir, common: shared ? path.resolve(dir, shared) : dir, folder };
}
async function gitStamp(root) {
  const found = await gitFolders(root);
  if (!found) return null;
  const time = file => fs.stat(file).then(stat => stat.mtimeMs, () => 0);
  const times = await Promise.all([...GIT_STAMP.map(name => time(path.join(found.dir, name))), time(path.join(found.common, 'FETCH_HEAD'))]);
  return [found.folder.mtimeMs, ...times].join(':');
}
function watchProject(project) {
  return watchProjectFiles(project.root, paths => { project.fsVersion++; broadcast(project, { type: 'fs', paths }); });
}
// The roots the Git panel reads (a repository's folder, or its ADE worktree while that is on), each with a watcher on its git folders and, for a
// worktree (outside the project folder, so the project watcher does not see it), on its files. A change bumps that root's versions, which key the
// status cache, and tells the windows (`git/changed`, at most every 300 ms) so they read status when it changed instead of every few seconds.
function gitChanged(project) {
  if (project.gitNotice) return;
  project.gitNotice = setTimeout(() => { project.gitNotice = null; if (projects.get(project.id) === project) broadcast(project, { type: 'git/changed' }); }, 300);
  project.gitNotice.unref?.();
}
async function syncGitWatch(project) {
  // Same choice as the routes (repositoryRuntime): a repository's worktree is read only in a multi-repository project.
  const roots = new Map(project.repositories.map(repo => project.multiRepo && repo.worktreeEnabled ? [repo.worktreePath, true] : [repo.path, false]));
  project.gitWatch ??= new Map();
  for (const [root, entry] of project.gitWatch) if (!roots.has(root)) { entry.git?.close(); entry.files?.close(); project.gitWatch.delete(root); }
  for (const [root, worktree] of roots) {
    if (project.gitWatch.has(root)) continue;
    const entry = { version: 0, fsVersion: 0, git: null, files: null };
    project.gitWatch.set(root, entry);
    const found = await gitFolders(root);
    if (found) entry.git = watchGitFolders([found.dir, found.common], () => { entry.version++; gitChanged(project); });
    if (worktree) entry.files = watchProjectFiles(root, () => { entry.fsVersion++; gitChanged(project); });
  }
}
function closeGitWatch(project) {
  clearTimeout(project.gitNotice); project.gitNotice = null;
  for (const entry of project.gitWatch?.values() ?? []) { entry.git?.close(); entry.files?.close(); }
  project.gitWatch?.clear();
}
// What a status read of `root` is keyed on: git's own files (the times of index, HEAD and logs/HEAD, which a command run a moment ago has already
// changed, plus the git watcher's count for the rest: refs, packed-refs, a fetch) and the files (the project watcher, or the worktree's own).
// null when the files are not watched: then every read runs git.
async function gitReadKey(project, root, worktree) {
  const watch = project.gitWatch?.get(root);
  const files = worktree ? (watch?.files?.watching ? `w${watch.fsVersion}` : null) : (project.watcher?.watching ? `p${project.fsVersion}` : null);
  if (!files) return { files: null, key: null };
  const stamp = await gitStamp(root);
  return { files, key: stamp ? `${stamp}|${watch?.git?.watching ? `g${watch.version}` : 'g-'}|${files}` : null };
}
function snapshot(project) {
  return { id: project.id, root: project.root, multiRepo: project.multiRepo, repositories: project.repositories.map(({ id, name, path: repoPath, worktreeEnabled, worktreePath, branch }) => ({ id, name, path: repoPath, worktreeEnabled, worktreePath: worktreeEnabled ? worktreePath : null, branch: worktreeEnabled ? branch : null })), ui: project.state.ui,
    chats: [...project.chats].map(([id, chat]) => ({ id, state: chat.state() })),
    terminals: [...project.terminals].map(([id, terminal]) => ({ id, exited: terminal.exited, cwd: terminal.cwd, ...terminal.sizing.size, startedAt: terminal.startedAt, activeAt: terminal.activeAt, inputAt: terminal.inputAt })) };
}
// A GUI-launched app often inherits a PATH without the user's CLI install dirs (~/.local/bin, npm global), so add the usual ones.
{
  const home = os.homedir(), sep = path.delimiter;
  const extra = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'npm'), '/usr/local/bin', '/opt/homebrew/bin'].filter(Boolean);
  const key = Object.keys(process.env).find(name => name.toLowerCase() === 'path') || 'PATH';
  const current = (process.env[key] || '').split(sep).filter(Boolean);
  const missing = extra.filter(dir => !current.some(item => path.resolve(item).toLowerCase() === path.resolve(dir).toLowerCase()) && fsSync.existsSync(dir));
  if (missing.length) process.env[key] = [...current, ...missing].join(sep);
}
// What approved plugins add to terminals opened from now on (docs/PLUGINS.md). It comes only from the main process over IPC,
// which has already limited each plugin to its declared env prefix, bin folder and MCP script.
let pluginTerminal = { node: null, plugins: [] };
// One of this process's own MCP servers over HTTP on this PC. Port and token are kept in a file, so a chat whose agent outlived the last server (it is taken
// over, not restarted) still reaches the tool. Null when it could not listen: the chats then start the stdio copy.
async function ownMcpHttp(file, definition) {
  try {
    const linkFile = path.join(dataRoot, file);
    let saved = null;
    try { saved = JSON.parse(await fs.readFile(linkFile, 'utf8')); } catch { /* the first start */ }
    const token = /^[0-9a-f]{48}$/.test(saved?.token ?? '') ? saved.token : randomBytes(24).toString('hex');
    const server = await listenMcpHttp({ definition, token, port: Number.isInteger(saved?.port) ? saved.port : 0, ask: async () => null });
    server.unref();
    const port = server.address().port;
    if (saved?.token !== token || saved?.port !== port) await fs.writeFile(linkFile, JSON.stringify({ port, token }), { mode: 0o600 });
    return { url: `http://127.0.0.1:${port}/mcp`, token };
  } catch { return null; }
}
// The feedback tool also answers over HTTP on this PC, served by this process, so a chat starts no process of its own for it (terminals still run feedback-mcp.js).
const feedbackMcpHttp = await ownMcpHttp('feedback-mcp.json', feedbackMcpDefinition(feedbackIncoming)), todoMcpHttp = await ownMcpHttp('todo-mcp.json', todoMcpDefinition);
// The chat commands of the running API v3 plugins ({ name, description, hint?, prompt, plugin }); `chat/commands` offers them.
let pluginSlash = [];
// The plugins' stdio MCP servers run once per project folder and are shared by the chats there (mcp-gateway.js); off with ADE_MCP_SHARE=0.
// Started when the server starts, on the port and token of the last start (kept in a file), so a chat whose agent outlived the server still reaches it.
const mcpGateway = createMcpGateway({ env: () => ({ ...process.env, ...pluginEnv() }) });
if (process.env.ADE_MCP_SHARE !== '0') {
  try { await mcpGateway.start({ linkFile: path.join(dataRoot, 'mcp-gateway.json') }); setMcpGateway(mcpGateway); } catch { /* chats start their own copies */ }
}
try { await roleWork.start({ linkFile: path.join(dataRoot, 'role-mcp.json') }); } catch (error) { console.warn(`역할에 맞는 일을 맡기는 서버를 시작하지 못했습니다: ${error.message}`); }
try { await artifactPages.start({ linkFile: path.join(dataRoot, 'artifact-mcp.json') }); } catch (error) { console.warn(`아티팩트를 한 계정에 모으는 서버를 시작하지 못했습니다: ${error.message}`); }
const SLASH_NAME = /^[a-z][a-z0-9-]{1,31}$/;
function configurePlugins(config) {
  const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');
  const plugins = Array.isArray(config?.plugins) ? config.plugins.filter(plugin => plugin && typeof plugin.id === 'string' && plugin.env && typeof plugin.env === 'object' && strings(plugin.path) && Object.values(plugin.env).every(value => typeof value === 'string')
    && (plugin.mcp === null || (typeof plugin.mcp?.name === 'string' && typeof plugin.mcp.command === 'string' && strings(plugin.mcp.args) && (plugin.mcp.disabledTools === undefined || strings(plugin.mcp.disabledTools))))) : [];
  pluginTerminal = { node: typeof config?.node === 'string' ? config.node : null, plugins };
  // A config without the list (a sender that does not know it) leaves the mode on.
  setOrchOn(!Array.isArray(config?.builtins) || config.builtins.includes('orchestrator'));
  // The windows ask for the screens again when they change: the plugin state they hear of may come before this list.
  if (pluginUi.configure(config?.ui)) tellScreens({ type: 'plugins/ui-changed' });
  const pagesChanged = pluginPages.configure(config?.pages), panelsChanged = pluginPanels.configure(config?.panels), waitsChanged = setWaitTools(config?.waits);
  const names = value => Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.length <= 60).slice(0, 32) : [];
  const grants = new Map(Object.entries(config?.grants && typeof config.grants === 'object' ? config.grants : {}).filter(([id, grant]) => PLUGIN_ID.test(id) && grant && typeof grant === 'object')
    .map(([id, grant]) => [id, { dbs: names(grant.dbs), workflows: names(grant.workflows), workspace: grant.workspace === true, apiVersion: Number.isSafeInteger(grant.apiVersion) ? grant.apiVersion : 6, read: READS.filter(kind => Array.isArray(grant.read) && grant.read.includes(kind)) }]));
  const grantsChanged = JSON.stringify([...grants]) !== JSON.stringify([...pluginGrants]);
  pluginGrants = grants;
  if (pagesChanged || grantsChanged) tellScreens({ type: 'plugins/pages-changed' });
  if (panelsChanged || waitsChanged) tellScreens({ type: 'plugins/panels-changed' });
  pluginSlash = (Array.isArray(config?.slash) ? config.slash : []).filter(item => item && /^[a-z0-9][a-z0-9-]{1,39}$/.test(item.plugin ?? '') && SLASH_NAME.test(item.name ?? '') && typeof item.description === 'string' && typeof item.prompt === 'string' && item.prompt.length <= 16384 && (item.hint === undefined || typeof item.hint === 'string'))
    .slice(0, 64).map(({ plugin, name, description, hint, prompt }) => ({ name, description: description.slice(0, 200), ...(hint && { hint: hint.slice(0, 60) }), prompt, plugin }));
  applyMcpServers();
}
// MoonerADE's own MCP server for the agents it starts: `ade_feedback_draft` (feedback-mcp.js) leaves a draft in the feedback
// inbox for a person to review. Off with the setting "채팅 에이전트가 피드백 초안을 넣을 수 있게". It runs on the terminals' Node
// (outside the install folder, see the desktop's setupPlugins) when there is one.
function applyMcpServers() {
  const own = feedbackAgentTool ? [{ name: 'ade_feedback', autoApprove: true, command: pluginTerminal.node || process.execPath, args: [path.join(import.meta.dirname, 'feedback-mcp.js'), feedbackIncoming], ...(feedbackMcpHttp && { http: feedbackMcpHttp }) }] : [];
  // The steps a chat shows while it works (chat-todos.js): chats only, and never a permission prompt for it.
  own.push({ name: TODO_SERVER, command: pluginTerminal.node || process.execPath, args: [path.join(import.meta.dirname, 'chat-todos.js')], chatOnly: true, autoApprove: true, ...(todoMcpHttp && { http: todoMcpHttp }) });
  setAgentMcpServers([...own, ...pluginTerminal.plugins.map(plugin => plugin.mcp).filter(Boolean).filter(server => server.name !== 'ade_feedback' && server.name !== TODO_SERVER)]);
  mcpGateway.sync(agentMcpServerList());
}
const agentModelProbes = new Map();
// Which CLI build a probe would start: the real file behind the first `name` on PATH and its mtime. An update swaps the file (or the symlink target),
// so the stamp changes and the cached model list is dropped at once instead of waiting out the TTL.
const MODEL_PROBE_TTL = 5 * 60_000;
function cliStamp(agent, env) {
  try {
    for (const dir of String(env?.PATH ?? process.env.PATH ?? '').split(path.delimiter)) for (const name of process.platform === 'win32' ? [`${agent}.exe`, `${agent}.cmd`] : [agent]) {
      const file = path.join(dir, name);
      if (dir && fsSync.existsSync(file)) { const real = fsSync.realpathSync(file); return `${real}:${fsSync.statSync(real).mtimeMs}`; }
    }
  } catch {}
  return '';
}
function agentModelProbe(agent, root, refresh = false) {
  const env = chatEnv(agent), key = JSON.stringify([agent, root, pluginEnv().CODEX_HOME ?? '', agentKeys.signature(agent), cliStamp(agent, env())]);
  const previous = agentModelProbes.get(key);
  if (previous && (!previous.result || (!refresh && Date.now() - previous.at <= MODEL_PROBE_TTL))) return previous;
  const entry = { at: Date.now(), result: null, promise: probeAgentModels({ agent, cwd: root, env, executableArgs: chatArgs(agent) }) };
  agentModelProbes.set(key, entry);
  void entry.promise.then(result => { entry.result = result; entry.at = Date.now(); }, () => {
    if (agentModelProbes.get(key) === entry) agentModelProbes.delete(key);
  });
  if (agentModelProbes.size > 32) agentModelProbes.delete(agentModelProbes.keys().next().value);
  return entry;
}
const grokModels = createAcpModelCache({ file: path.join(dataRoot, 'grok-models.json') });
await grokModels.load();
let modelsProbe = null; // { at, root, promise } for chat/models; the default model can come from a project's own settings, so it is per project folder
const commandsProbes = new Map(); // cwd + config -> { at, promise }
const commandMeta = new Map(); // agent + cwd + config -> { at, promise } of the command files' metadata
// The only helper CLI start there is (see probeInit): its init event holds the folder's slash commands and the model it resolved, so the command menu and
// the default model share one answer per folder and hour. Never rejects. A failed answer (null: no CLI, no login) is kept for five minutes, not
// dropped at once: each ask starts the CLI for up to 25 seconds, and the menu and model list ask on every chat that opens.
const initProbes = new Map(); // cwd + config -> { at, promise, failed }
function claudeInit(cwd, env, refresh = false) {
  const configDir = (typeof env === 'function' ? env() : env)?.CLAUDE_CONFIG_DIR ?? '', key = JSON.stringify([cwd, configDir, agentKeys.signature('claude'), agentSettings.values('claude').connectors]); // the connectors add their prompts to the command list
  let cached = initProbes.get(key);
  if (!cached || refresh || Date.now() - cached.at > (cached.failed ? 5 * 60_000 : 3_600_000)) {
    cached = { at: Date.now(), promise: probeInit({ env, cwd }), failed: false };
    initProbes.set(key, cached);
    const entry = cached;
    void entry.promise.then(init => { if (!init) { entry.failed = true; entry.at = Date.now(); } });
    if (initProbes.size > 32) initProbes.delete(initProbes.keys().next().value);
  }
  return cached.promise;
}
// The account a new chat of a project starts on: the one Settings names. A project whose allowed .envrc names another CLI folder means the login in that folder,
// in the place of one that is itself only the login of a CLI folder.
async function startAccount(project, agent) {
  const id = agentKeys.defaultId(agent), current = agentKeys.launch(agent, id);
  if (!current.folder) return id;
  const named = await accounts(agent, project).catch(() => null);
  if (named?.from !== 'direnv' || !named.dir || samePath(named.dir, current.folder)) return id;
  return (await loginSync.folder(agent, named.dir).catch(() => null))?.id ?? id;
}
// What a chat of `agent` launches with: the plugin environment plus the API key when the user chose one for that agent (Settings > AI 툴).
// `auth` is the chat's own login choice (its meta); the chat passes it at every start.
// `account` is the chat's own account id; without one (model probes, the catalog) the account Settings starts new chats on.
const launchOf = (agent, account) => agentKeys.launch(agent, account === undefined ? agentKeys.defaultId(agent) : account);
const chatEnv = agent => account => ({ ...pluginEnv(), ...signatureEnv, ...launchOf(agent, account).env });
const chatArgs = agent => account => launchOf(agent, account).args;
// The running CLIs that use a signed-in Claude account folder (claude-home.js createClaudeHomeHolds). Chats register their process, terminals their pty.
const claudeHomeHolds = createClaudeHomeHolds(), holdClaudeHome = claudeHomeHolds.hold, claudeHomeBusy = claudeHomeHolds.busy;
// Chats and runners that start together must not relink an account folder under each other: choosing the folder and reserving it is one step at a time.
// The reservation covers the time until the chat's process exists and holds the folder itself (it expires on its own if the start fails).
const RESERVE_MS = 30_000;
let claudeHomeQueue = Promise.resolve();
const claudeHomeSerial = work => { const run = claudeHomeQueue.then(work, work); claudeHomeQueue = run.catch(() => {}); return run; };
// What a chat needs to know about the accounts (chat.js `accounts`). `prepare` runs before every start: the keychain may have been locked at
// launch, and a Codex ChatGPT account's own CODEX_HOME is brought in line with the chat's history folder (codex-home.js).
const chatAccounts = agent => ({
  get: id => agentKeys.get(agent, id),
  // A chat's running CLI uses `home` for `source`; ends when the process does.
  hold(home, source, proc, stopIdle) {
    const release = holdClaudeHome(home, source, () => proc.exitCode === null && !proc.signalCode, stopIdle);
    proc.once('close', release);
  },
  // The folder of ADE's a signed-in Claude account runs in (no side effects), or null (a key, an account kept in the CLI's own folder).
  homeOf: id => agent === 'claude' ? agentKeys.launch(agent, id).claudeHome ?? null : null,
  legacyId: auth => agentKeys.legacyId(agent, auth),
  loginId: () => agentKeys.loginId(agent),
  unnamed: id => agentKeys.unnamed(agent, id),
  // The folder of an account kept in the CLI's own folder: a chat whose account moved to another folder starts its CLI again (chat.js launchKeyOf).
  // A token that was replaced does the same.
  folderOf: id => agentKeys.launch(agent, id).folder ?? agentKeys.tokenStamp(agent, id),
  // The account a chat saved with the CLI's login runs on: the one signed in in the folder its history is in, else what that login became. `sure`: only when it is that very login.
  async settle(id, { configDir, sure = false } = {}) {
    if (id !== CLI_ACCOUNT) return id;
    if (configDir && !samePath(configDir, cliFolder(agent, { env: accountEnvironment() }).folder)) { const own = await loginSync.folder(agent, configDir).catch(() => null); if (own) return own.id; }
    return agentKeys.movedId(agent, { sure }) ?? id;
  },
  authOf: id => agentKeys.authOf(agent, id),
  keyId: () => agentKeys.keyId(agent),
  identity: id => agentKeys.identity(agent, id),
  async prepare(id, { configDir, sessionId }) {
    await agentKeys.unlock();
    // The CLI may have signed in as somebody else a moment ago: the chat runs on its own account, not on whoever is in the folder now.
    if (agentKeys.launch(agent, id).folder) await loginSync.check(agent);
    const launch = agentKeys.launch(agent, id);
    if (launch.missing) return { missing: launch.missing };
    if (launch.folder) {
      if (configDir && sessionId && !samePath(configDir, launch.folder)) await carrySession({ agent, from: configDir, to: launch.folder, sessionId }).catch(error => console.warn(`대화 기록을 계정 폴더로 옮기지 못했습니다: ${error.message}`));
      return { folder: launch.folder, named: launch.viaVariable || agent === 'codex' };
    }
    if (launch.codexHome) {
      try { await ensureCodexHome({ home: launch.codexHome, source: configDir, link: launch.link }); }
      catch (error) { throw fault('ACCOUNT_MISSING', `Codex 계정 폴더를 준비하지 못했습니다: ${error.message}`, 409); }
    }
    let claudeHome = launch.claudeHome ?? null, reserved = null;
    if (launch.claudeHome) {
      try {
        const result = await claudeHomeSerial(async () => {
          // The account folder follows the chat's history folder; only while a running CLI still uses it for another one, this chat gets a folder of its own, with its own sign-in.
          const picked = await claudeHomeFor({ home: launch.claudeHome, source: configDir, busy: claudeHomeBusy });
          await ensureClaudeHome({ home: picked.home, source: configDir, stateFile: claudeStateFile(configDir) });
          if (picked.derived && !(await readClaudeLogin({ env: { CLAUDE_CONFIG_DIR: picked.home }, strict: true }).catch(() => null)) && !(await readClaudeHomeIdentity(picked.home).catch(() => null))) return { picked, loginNeeded: { home: picked.home, source: configDir } };
          const until = Date.now() + RESERVE_MS;
          return { picked, release: claudeHomeHolds.hold(picked.home, configDir, () => Date.now() < until) };
        });
        if (result.loginNeeded) return { loginNeeded: result.loginNeeded };
        claudeHome = result.picked.home; reserved = result.release;
        if (sessionId) await restoreSession({ source: configDir, sessionId, others: await knownSources(path.join(dataRoot, 'claude-homes'), [path.join(os.homedir(), '.claude')]) }).catch(() => null);
      }
      catch (error) { throw fault('ACCOUNT_MISSING', `Claude 계정 폴더를 준비하지 못했습니다: ${error.message}`, 409); }
    }
    return { codexHome: launch.codexHome ?? null, claudeHome, reserved };
  }
});
// Settings changed the accounts: open chats only refresh what they show (a renamed or removed account); none restarts or changes account.
function accountsChanged() {
  agentModelProbes.clear(); modelsProbe = null; apiCatalog = null; artifactPages.changed();
  for (const project of projects.values()) for (const chat of project.chats.values()) chat.refreshAccount?.();
  for (const socket of clients) send(socket, { type: 'agent-accounts/changed' });
}
// A setting the CLIs share changed, here or in the CLI: the settings page and every chat show it, and a chat that has not started yet starts with it.
const idleCompactSetting = () => { const { idleCompact, idleCompactMinK } = agentSettings.values('claude'); return { enabled: idleCompact !== false, minK: idleCompactMinK }; };
function agentSettingsChanged(agent) {
  if (agent === 'claude') { initProbes.clear(); modelsProbe = null; } else agentModelProbes.clear(); // what they answer includes the default model
  for (const project of projects.values()) for (const chat of project.chats.values()) if (chat.agent === agent) { chat.resyncDefaults?.(); chat.resyncIdleCompact?.(); }
  for (const socket of clients) send(socket, { type: 'agent-settings/changed' });
}
accountsFollowed = true;
loginSync.watch();
agentSettings.watch();
const accountProfile = token => claudeProfile(token, { userAgent: `MoonerADE/${appVersion}` });
const accountLogins = createAccountLogins({ terminal: new LocalTerminal({ ptyFactory }), dataRoot, baseEnv: () => pluginEnv(),
  resolve: (file, args, env) => resolveTerminalCommand(file, args, { env: { ...process.env, ...env } }),
  onToken: ({ token, hint, replace }) => addTokenAccount('claude', { token, hint, replace, expiresAt: Date.now() + CLAUDE_TOKEN_MS }),
  // To an account of the list it is a new login for that account; anybody else is a new account.
  onClaudeLogin: async ({ id, home, identity, label }) => { const added = await loginSync.renew('claude', home) ?? await agentKeys.addClaudeLogin({ id, home, identity, label }); usage.forget('claude'); accountsChanged(); return added; },
  onCodexLogin: async ({ id, home, identity }) => { const added = await loginSync.renew('codex', home) ?? await agentKeys.addCodexLogin({ id, home, identity }); usage.forget('codex'); accountsChanged(); return added; } });
// A long-lived token as an account (account-token.js): asked whose it is first, so a refused one is never added. `hint`: the e-mail to name it by when nobody says.
const askToken = (agent, token) => identifyToken(agent, token, { profile: accountProfile, logins: () => agentKeys.status().agents[agent].accounts, env: { ...process.env, ...pluginEnv() }, userAgent: `MoonerADE/${appVersion}` });
async function addTokenAccount(agent, { token: pasted, label, hint, replace, expiresAt }) {
  const token = readToken(agent, pasted), ends = tokenEnd(expiresAt), who = await askToken(agent, token);
  const added = await agentKeys.addToken(agent, { token, label: label || (hint && !who.identity?.email && replace === undefined ? `${hint} (토큰)` : undefined), identity: who.identity, expiresAt: who.expiresAt ?? ends, replace });
  usage.forgetAccount(agent, added.id); rotation.forget(agent, added.id); accountsChanged();
  return { ...added, ...(!who.checked && { unchecked: true }) };
}
// The folders open projects' .envrc name for an agent's account (CLAUDE_CONFIG_DIR, CODEX_HOME): logins that may live outside the default folder.
async function envrcAccountDirs(agent) {
  const dirs = new Set();
  for (const project of projects.values()) { const found = await accounts(agent, project).catch(() => null); if (found?.from === 'direnv' && found.dir) dirs.add(found.dir); }
  return [...dirs];
}
// How many open chats run on each account (Settings shows it next to the account; a removed account's chats ask for another at their next start).
function accountUse() {
  const use = { claude: {}, codex: {}, grok: {} };
  for (const project of projects.values()) for (const chat of project.chats.values()) { const id = chat.accountId?.(); if (id && use[chat.agent]) use[chat.agent][id] = (use[chat.agent][id] ?? 0) + 1; }
  return use;
}
// What the settings page shows. `terminal` (per agent): the account the CLI in a terminal is signed in as, and why that is not the chosen one while it is not.
function accountStatus() {
  const status = agentKeys.status();
  for (const [agent, entry] of Object.entries(status.agents)) entry.terminal = loginSync.terminal(agent);
  return { ...status, cacheTtl: agentSettings.values('claude').cacheTtl };
}
const setCacheTtl = ttl => agentSettings.set('claude', { cacheTtl: typeof ttl === 'string' ? ttl : '' });
async function agentAccountAction(action, input = {}) {
  const agent = input.agent;
  if (action === 'agent-accounts/status') { await agentKeys.unlock(); await loginSync.checkAll(); return { ...accountStatus(), use: accountUse() }; }
  if (action === 'agent-accounts/cache-ttl') { await setCacheTtl(input.cacheTtl); return accountStatus(); }
  if (action === 'agent-accounts/add-key') { const added = await agentKeys.addKey(agent, { key: input.key, label: input.label }); if (input.makeDefault === true) await agentKeys.setDefault(agent, added.id); accountsChanged(); return added; }
  if (action === 'agent-accounts/add-token') { if (!['claude', 'codex'].includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.'); return addTokenAccount(agent, { token: input.token, label: input.label, replace: input.id, expiresAt: input.expiresAt }); }
  if (action === 'agent-accounts/update') { const updated = await agentKeys.update(agent, input.id, { label: input.label }); accountsChanged(); return updated; }
  if (action === 'agent-accounts/default') { await agentKeys.setDefault(agent, input.id); await loginSync.check(agent); accountsChanged(); return accountStatus(); }
  if (action === 'agent-accounts/remove') {
    const using = accountUse()[agent]?.[input.id] ?? 0;
    if (using && input.force !== true) throw fault('ACCOUNT_IN_USE', `열린 채팅 ${using}개가 이 계정을 쓰고 있습니다.`, 409);
    const removed = await agentKeys.remove(agent, input.id);
    if (removed.kind === 'codex-login' && removed.home?.startsWith(path.join(dataRoot, 'codex-homes') + path.sep)) await fs.rm(removed.home, { recursive: true, force: true }).catch(() => {});
    // The links go (never what they point to), then the sign-in is ended so its tokens are not left behind in the keychain.
    if (removed.kind === 'claude-login' && removed.home?.startsWith(path.join(dataRoot, 'claude-homes') + path.sep)) await accountLogins.removeClaudeLogin(removed.home).catch(() => {});
    // The folder of its own it had before its login moved into the CLI's: only the folder goes, the CLI stays signed in.
    if (removed.inPlace && ['claude', 'codex'].includes(agent)) await (agent === 'claude' ? removeClaudeHome : home => fs.rm(home, { recursive: true, force: true }))(agentKeys.homeFor(agent, removed.id)).catch(() => {});
    accountsChanged(); return { ok: true };
  }
  if (action === 'agent-accounts/discover') {
    if (!['claude', 'codex'].includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.');
    await loginSync.check(agent);
    const listed = agentKeys.status().agents[agent].accounts;
    // Whose sign-ins are registered: a token of the same person is an account of its own, so it says nothing about a folder's.
    const registered = { identities: new Set(listed.filter(item => item.kind !== 'token').map(item => item.identity?.accountKey).filter(Boolean)), keys: new Set(listed.map(item => agentKeys.secretHash(agent, item.id)).filter(Boolean)), links: new Set(listed.map(item => item.link).filter(Boolean)) };
    const found = await discoverAccounts(agent, { env: { ...process.env, ...pluginEnv() }, registered, extraDirs: await envrcAccountDirs(agent), profile: accountProfile });
    // A folder that is an account's own place is that account, also while nobody can be asked whose login it is (offline).
    const places = agentKeys.folders(agent);
    return found.map(item => item.kind === 'login-dir' && places.some(place => samePath(place.folder, item.path)) ? { ...item, registered: true } : item);
  }
  if (action === 'agent-accounts/import') {
    const found = await resolveSource(agent, input.source, { env: { ...process.env, ...pluginEnv() }, extraDirs: await envrcAccountDirs(agent) });
    if (!found) throw fault('NOT_FOUND', '이 계정을 다시 찾지 못했습니다. 목록을 새로 고친 뒤 다시 시도하세요.', 404);
    let added;
    if (found.kind === 'key') added = await agentKeys.addKey(agent, { key: found.secret, label: input.label || `${found.name} ${found.secret.slice(-4)}` });
    else if (found.kind === 'token') return addTokenAccount(agent, { token: found.secret, label: input.label });
    // A login in a folder of the user's own is registered where it is: nothing is copied, no second sign-in.
    else if (found.kind === 'folder') {
      added = await loginSync.folder(agent, found.dir, { force: true });
      if (!added) throw fault('ACCOUNT_UNREADABLE', '이 폴더의 로그인을 읽지 못했습니다. 터미널에서 그 폴더로 CLI를 한 번 실행한 뒤 다시 시도하세요.', 409);
    }
    accountsChanged(); return added;
  }
  // Re-reads who an account is (its e-mail and plan) without touching its secret.
  if (action === 'agent-accounts/refresh') {
    const found = agentKeys.get(agent, input.id);
    if (!found) throw fault('NOT_FOUND', '계정을 찾지 못했습니다.', 404);
    if (found.inPlace) { await loginSync.check(agent); accountsChanged(); return agentKeys.get(agent, input.id); }
    let identity = null;
    if (found.kind === 'token') {
      const token = agentKeys.tokenOf(agent, input.id);
      if (!token) throw fault('ACCOUNT_UNREADABLE', '저장된 토큰을 읽지 못했습니다. 키체인 잠금을 푼 뒤 다시 시도하세요.', 409);
      const who = await askToken(agent, token);
      if (!who.checked) throw fault('ACCOUNT_UNREADABLE', '지금은 토큰을 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도하세요.', 409);
      identity = who.identity;
      if (!identity) return found; // it works, and says nothing about whose it is
    }
    if (found.kind === 'codex-login') { const read = await readCodexIdentity(path.join(found.home, 'auth.json')); identity = read && { accountKey: read.accountKey, email: read.email, plan: read.plan }; }
    if (found.kind === 'claude-login') { const read = await readClaudeHomeIdentity(found.home); identity = read && { accountKey: read.accountKey, email: read.email, plan: read.plan, org: read.org }; }
    if (!identity) throw fault('ACCOUNT_UNREADABLE', '계정 정보를 읽지 못했습니다.', 409);
    const updated = await agentKeys.update(agent, input.id, { identity }); accountsChanged(); return updated;
  }
  if (action === 'agent-accounts/login-start') return accountLogins.start(agent, { hint: input.hint, method: input.method, replace: input.replace });
  if (action === 'agent-accounts/login-status') return accountLogins.status(input.id);
  if (action === 'agent-accounts/login-input') return accountLogins.input(input.id, input.text);
  if (action === 'agent-accounts/login-cancel') return accountLogins.cancel(input.id);
  throw fault('NOT_FOUND', '알 수 없는 요청입니다.', 404);
}
// Claude's model list: with an API key the CLI keeps no catalog of its own, so ask the Models API (cached an hour per key); otherwise the CLI's catalog.
// The list depends on the account: the CLI keeps one catalog file per organization, so it is read for the chat's own account (else the one Settings starts new chats on).
// Claude's launch environment for one account: the plugin environment plus the account's own config folder (a chat sets that one itself at its start).
const claudeEnvOf = account => { const launch = launchOf('claude', account); return { ...chatEnv('claude')(account), ...(launch.claudeHome && { CLAUDE_CONFIG_DIR: launch.claudeHome }) }; };
let apiCatalog = null; // { key, at, promise }
// The organization of a subscription-token account, from its stored identity (`claude:<person>/<organization>`, or `claude:<organization>` when nobody said whose it is); null for any other account or when it was never read.
// A token has no sign-in folder, so this is the only thing that says whose `tok-*` catalog file is its own.
function tokenOrgOf(account) {
  const found = agentKeys.get('claude', account === undefined ? agentKeys.defaultId('claude') : account);
  const key = found?.kind === 'token' ? String(found.identity?.accountKey ?? '') : '';
  return key.split(/[:/]/).at(-1) || null;
}
const catalogScopeOf = async account => claudeCatalogScope({ ...process.env, ...claudeEnvOf(account) }, os.homedir(), tokenOrgOf(account));
async function claudeCatalog(refresh = false, account) {
  const env = claudeEnvOf(account), apiKey = env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY;
  const fromCli = async () => readModelCatalog(undefined, await catalogScopeOf(account));
  if (!apiKey) return fromCli();
  if (!apiCatalog || apiCatalog.key !== apiKey || refresh || Date.now() - apiCatalog.at > 3_600_000) {
    const entry = { key: apiKey, at: Date.now(), promise: fetchApiModelCatalog({ apiKey, baseURL: env.ANTHROPIC_BASE_URL ?? process.env.ANTHROPIC_BASE_URL }) };
    apiCatalog = entry;
    entry.promise.then(list => { if (!list.length && apiCatalog === entry) apiCatalog = null; }); // a failed request is retried next time
  }
  // A key whose request failed has no list yet: never the sign-in's (another account, maybe another organization); the picker shows its plain names until the next try.
  return apiCatalog.promise;
}
// The CLI only rewrites its catalog while it runs. Asked for an account (a model list is opened), a stale catalog is refreshed by one short CLI start, at most once a minute per config folder.
const catalogRefreshes = new Map(); // config folder -> { at, promise }
function refreshClaudeCatalog(account) {
  const env = claudeEnvOf(account);
  if (env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY) return Promise.resolve(null);
  const key = env.CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR ?? '';
  let entry = catalogRefreshes.get(key);
  if (!entry || Date.now() - entry.at > 60_000) {
    entry = { at: Date.now(), promise: refreshModelCatalog({ env: () => claudeEnvOf(account), waitMs: 20_000, tokenOrg: tokenOrgOf(account) }).then(result => { if (result.status === 'refreshed') modelsProbe = null; return result; }, () => null) };
    catalogRefreshes.set(key, entry);
    if (catalogRefreshes.size > 16) catalogRefreshes.delete(catalogRefreshes.keys().next().value);
  }
  return entry.promise;
}
// Grok Build's model screen. A stored list (the open chat, the last answer, or Grok's own models_cache.json) is returned
// at once. Starting `grok agent stdio` just to list models takes several seconds and contends with the chat already running.
async function grokModelsAnswer(project, input) {
  if (input.refresh === true) return null;
  const home = pluginEnv().GROK_HOME || path.join(os.homedir(), '.grok');
  const key = grokModels.key(home, agentKeys.signature('grok'));
  const read = chat => {
    const state = chat.state(), catalog = state.capabilities?.catalog ?? [];
    return catalog.length ? { models: state.model ? { '': state.model } : {}, catalog, configOptions: state.capabilities.configOptions ?? [] } : null;
  };
  const stored = grokModels.get(key);
  const saved = stored?.catalog?.length ? { at: stored.at, models: stored.model ? { '': stored.model } : {}, catalog: stored.catalog, configOptions: stored.configOptions ?? [] } : null;
  const installed = await readGrokInstalledCatalog(home);
  const picked = pickGrokModelList({
    live: [...project.chats.values()].filter(chat => chat.agent === 'grok').map(read).find(Boolean) ?? null,
    saved, installed: installed.catalog, installedAt: installed.mtimeMs
  });
  if (!picked) return null;
  if (picked.source === 'live') grokModels.note(key, { model: picked.models[''] || null, catalog: picked.catalog, configOptions: picked.configOptions });
  else if (picked.source === 'file') grokModels.note(key, { model: stored?.model || null, catalog: picked.catalog });
  return { models: picked.models ?? {}, catalog: picked.catalog, configOptions: picked.configOptions ?? [] };
}
function pluginEnv() {
  if (!pluginTerminal.plugins.length) return {};
  const env = {}, dirs = pluginTerminal.plugins.flatMap(plugin => plugin.path);
  for (const plugin of pluginTerminal.plugins) Object.assign(env, plugin.env);
  if (pluginTerminal.node) env.ADE_PLUGIN_NODE = pluginTerminal.node;
  // The same key the environment already uses (Path on Windows), or the terminal would get two.
  const key = Object.keys(process.env).find(name => name.toLowerCase() === 'path') || 'PATH';
  if (dirs.length) env[key] = [...dirs, process.env[key] || ''].filter(Boolean).join(path.delimiter);
  return env;
}
// A slow cold start or a busy machine must not read as "not installed": retry once with a generous timeout.
async function probe(processes, file, args) {
  let failure;
  const command = resolveAgentCommand(file, args, { native: false });
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await processes.exec(command.file, command.args, { timeoutMs: 20000 }); }
    catch (error) { failure = error; if (error.code === 'ENOENT') break; }
  }
  throw failure;
}
async function readiness(root) {
  const result = {}, processes = new LocalProcesses({ cwd: root });
  for (const executable of ['codex', 'claude']) {
    let version;
    try {
      version = await probe(processes, executable, ['--version']);
      if (version.exitCode !== 0) throw new Error(`${executable} 실행 실패`);
    } catch (error) {
      const missing = error.code === 'ENOENT';
      result[executable] = { installed: !missing, authenticated: false, message: missing ? `${executable} 실행 파일을 PATH에서 찾을 수 없습니다.` : `${executable} 버전 확인에 실패했습니다: ${error.message}` };
      continue;
    }
    try {
      let authenticated = false;
      if (executable === 'codex') authenticated = await codexAuthenticated(root);
      else {
        const auth = await probe(processes, 'claude', ['auth', 'status', '--json']);
        authenticated = auth.exitCode === 0 && JSON.parse(auth.stdout).loggedIn === true;
      }
      result[executable] = { installed: true, authenticated, version: version.stdout.trim(), message: authenticated ? '준비됨' : `${executable} ${executable === 'codex' ? 'login' : 'auth login'} 실행 후 다시 확인하세요.` };
    } catch (error) { result[executable] = { installed: true, authenticated: false, version: version.stdout.trim(), message: `${executable} 로그인 상태를 확인하지 못했습니다: ${error.message}` }; }
  }
  return result;
}
// Each check starts the agent CLIs (several Node processes) and every project used to run it when it opened, so one reading
// is shared by all projects for a while; the "다시 확인" button forces a fresh one.
const READINESS_TTL = 10 * 60_000;
let agentReadiness = null;
// Claude Code and Codex CLI updates (the chat notice and its 업데이트 button). A new CLI changes the readiness reading and may change
// the model catalog and slash commands, so those are asked again afterwards; running chats keep the binary they started with (see claude-update.js).
const dropCliCaches = () => { agentReadiness = null; initProbes.clear(); modelsProbe = null; };
const execCli = (file, args, options) => {
  const command = resolveAgentCommand(file, args, { native: false });
  return new LocalProcesses({ cwd: os.homedir() }).exec(command.file, command.args, options);
};
const cliUpdaters = {
  claude: createCliUpdater({ agent: 'claude', exec: execCli, onUpdated: dropCliCaches }),
  codex: createCliUpdater({ agent: 'codex', exec: execCli, onUpdated: dropCliCaches }),
};
function cliUpdater(agent) {
  const updater = cliUpdaters[agent ?? 'claude'];
  if (!updater) throw fault('INVALID_INPUT', '업데이트할 CLI가 올바르지 않습니다.');
  return updater;
}
async function cachedReadiness(root, force) {
  if (force || !agentReadiness || (agentReadiness.done && Date.now() - agentReadiness.at > READINESS_TTL)) {
    const entry = { at: Date.now(), done: false, value: readiness(root) };
    agentReadiness = entry;
    entry.value.then(() => { entry.done = true; entry.at = Date.now(); }, () => { if (agentReadiness === entry) agentReadiness = null; });
  }
  const result = await agentReadiness.value;
  return { ...result, pty: { installed: typeof pty?.spawn === 'function', message: pty ? 'node-pty 로드됨, 실제 PTY 동작은 터미널을 열어 확인' : 'node-pty 설치 및 네이티브 빌드를 확인하세요.' } };
}

// `git status --short --branch` yields "## main...origin/main"; the UI and the integrate check need the bare name.
async function currentBranch(runtime) {
  const named = await runtime.processes.exec('git', ['branch', '--show-current']);
  if (named.exitCode === 0 && named.stdout.trim()) return named.stdout.trim();
  const head = await runtime.processes.exec('git', ['rev-parse', '--short', 'HEAD']);
  return head.exitCode === 0 ? `(HEAD ${head.stdout.trim()})` : '';
}
// The "## " header of `git status --branch`: "main...origin/main [ahead 1]", "No commits yet on main", or "HEAD (no branch)".
// null (detached HEAD) leaves the name to currentBranch.
function branchFromHeader(header) {
  const unborn = /^(?:No commits yet|Initial commit) on (.+)$/.exec(header);
  if (unborn) return unborn[1];
  if (!header || header.startsWith('HEAD (')) return null;
  return header.replace(/ \[[^\]]*\]$/, '').split('...')[0];
}
// One reading shared by every window (system-info.js).
const systemInfo = createSystemInfo();
// `owner/repo`, https://github.com/owner/repo(.git) and git@github.com:owner/repo(.git) are accepted; anything else could point git at another transport.
function parseGithubRepo(value) {
  const raw = text(value, 'GitHub 저장소').trim();
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(raw);
  if (!match || match[2] === '.' || match[2] === '..') throw fault('INVALID_REPOSITORY', 'GitHub 저장소 주소를 확인하세요. (owner/repo 또는 https://github.com/owner/repo)');
  const ssh = raw.startsWith('git@');
  return { url: ssh ? raw : `https://github.com/${match[1]}/${match[2]}.git`, name: match[2] };
}
const github = createGithub();
// The folders ADE knows as projects: the open ones and the recent ones.
async function knownProjectRoots() {
  const recent = await readJson(path.join(dataRoot, 'recent.json'), []).catch(() => []);
  return [...new Set([...[...projects.values()].filter(project => !project.internal && !project.headless).map(project => project.root), ...recent.map(item => item?.root).filter(root => typeof root === 'string' && path.isAbsolute(root))])];
}
async function cloneProject(input, show) {
  const repo = parseGithubRepo(input.url);
  const parent = path.resolve(text(input.parent, '저장 위치'));
  const folder = input.name ? text(input.name, '폴더 이름').trim() : repo.name;
  if (!/^[A-Za-z0-9_.-]+$/.test(folder) || folder === '.' || folder === '..') throw fault('INVALID_NAME', '폴더 이름에는 영문, 숫자, . _ - 만 쓸 수 있습니다.');
  await fs.mkdir(parent, { recursive: true });
  const target = path.join(parent, folder);
  const existing = await fs.readdir(target).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (existing && existing.length) throw fault('TARGET_EXISTS', `${target} 폴더가 이미 있고 비어 있지 않습니다.`);
  // A repository picked from one of this computer's GitHub accounts is cloned as that account; a typed address uses git's own credentials.
  const auth = input.account === undefined || input.account === '' ? { args: [], env: {} } : await github.cloneAuth(input.account);
  await new Promise((resolve, reject) => {
    execFile('git', [...auth.args, 'clone', '--', repo.url, target], { env: { ...process.env, ...auth.env, GIT_TERMINAL_PROMPT: '0' }, windowsHide: true, timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024 }, (error, _out, stderr) => {
      if (!error) return resolve();
      if (error.code === 'ENOENT') return reject(fault('GIT_MISSING', 'git이 설치되어 있지 않습니다.'));
      reject(fault('CLONE_FAILED', `클론하지 못했습니다. ${input.account ? `${input.account} 계정으로 접근할 수 없는 저장소이거나 로그인이 만료됐을 수 있습니다. 다른 계정을 고르거나 gh auth login 으로 다시 로그인하세요.` : '비공개 저장소라면 git 인증(gh auth login 등)을 먼저 설정하세요.'}\n${String(stderr || error.message).trim().slice(-500)}`));
    });
  });
  const opened = await openProject(target, { show });
  await rememberParent(parent);
  return opened;
}
// The parent folder of the last successful create/clone, kept on disk so it survives restarts (the browser origin may change
// between launches, so localStorage cannot hold it). Falls back to the home folder when it is unset or no longer exists.
async function rememberParent(parent) {
  await registryWrite(() => writeJson(path.join(dataRoot, 'picker.json'), { lastParent: parent })).catch(() => {});
}
async function defaultParent() {
  const saved = (await readJson(path.join(dataRoot, 'picker.json'), null).catch(() => null))?.lastParent;
  if (typeof saved === 'string' && saved) {
    const stat = await fs.stat(saved).catch(() => null);
    if (stat?.isDirectory()) return { path: saved };
  }
  return { path: os.homedir() };
}
// A fresh project: an empty folder under `parent`, optionally made a git repository, then opened like any other.
async function createProject(input, show) {
  const parent = path.resolve(text(input.parent, '만들 위치'));
  const folder = text(input.name, '프로젝트 이름').trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(folder) || folder === '.' || folder === '..') throw fault('INVALID_NAME', '프로젝트 이름에는 영문, 숫자, . _ - 만 쓸 수 있습니다.');
  await fs.mkdir(parent, { recursive: true });
  const target = path.join(parent, folder);
  const existing = await fs.readdir(target).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (existing && existing.length) throw fault('TARGET_EXISTS', `${target} 폴더가 이미 있고 비어 있지 않습니다.`);
  if (!existing) await fs.mkdir(target);
  if (input.git) {
    await new Promise((resolve, reject) => {
      execFile('git', ['init', '--', target], { windowsHide: true, timeout: 60_000 }, (error, _out, stderr) => {
        if (!error) return resolve();
        if (error.code === 'ENOENT') return reject(fault('GIT_MISSING', 'git이 설치되어 있지 않습니다.'));
        reject(fault('GIT_INIT_FAILED', `git 저장소를 만들지 못했습니다.\n${String(stderr || error.message).trim().slice(-500)}`));
      });
    }).catch(async error => {
      // Leave nothing behind for a folder this call made, so retrying with the same name works.
      if (!existing) await fs.rm(target, { recursive: true, force: true }).catch(() => {});
      throw error;
    });
  }
  const opened = await openProject(target, { show });
  await rememberParent(parent);
  return opened;
}
// Pinned projects never age out; only the unpinned ones are capped.
function trimRecent(list) {
  let unpinned = 0;
  return list.filter(item => item.pinned || ++unpinned <= 30);
}
// Terminal -> chat for a Claude that is completely at rest: nothing running, no dialog open, no background task or wakeup pending.
// Anything that cannot be verified refuses (the Claude is left untouched). Only then is the process ended, so the session has one writer
// again, and the same session continues as a chat. A half-typed prompt in the composer is not detectable and is lost with the process.
const SWITCH_BLOCKED = { turn: '응답 중입니다', background: '백그라운드 작업이 실행 중입니다', waiting: '승인 또는 질문을 기다리고 있습니다', scheduled: '예약된 작업이 남아 있습니다', unknown: '상태를 확인할 수 없습니다' };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function terminalToChat(project, id, newId, workspace, stop = false, tryIdle = false) {
  const refuse = why => fault('CHAT_SWITCH_UNSAFE', `Chat으로 전환할 수 없습니다: ${why}`, 409);
  const destination = chatFolder(project.directory, newId);
  if (await fs.stat(path.join(destination, 'meta.json')).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) throw refuse('이미 있는 채팅입니다');
  const terminal = project.terminals.get(id);
  if (!terminal || terminal.exited || !terminal.native.pid) throw fault('NOT_FOUND', '터미널을 찾을 수 없습니다.', 404);
  const table = await processTable([terminal.native.pid]).catch(() => null);
  const found = table && terminalProcesses(table)(terminal.native.pid);
  if (!found?.agent || !found.agentPid) throw refuse('실행 중인 에이전트를 찾지 못했습니다');
  if (found.ssh) throw refuse('SSH 터미널은 지원하지 않습니다');
  if (found.agent === 'codex') {
    const inputAt = terminal.inputAt;
    const confirmation = () => fault('CHAT_SWITCH_CONFIRM_STOP', 'Codex가 유휴 상태인지 확인할 수 없습니다. 중단 후 전환을 확인하세요.', 409);
    const idle = () => {
      const reported = terminal.status.reported;
      return reported?.agent === 'codex' && ['idle', 'done'].includes(reported.state);
    };
    if (!stop && !tryIdle) throw refuse('전환하면 실행 중인 작업과 미전송 입력이 종료됩니다. 중단 후 전환을 확인하세요');
    if (!stop && !idle()) throw confirmation();
    const agent = found.agent, configDir = await accounts.agentFolder(agent, found.agentPid, project.root, 'CODEX_HOME');
    const sessionId = await readTerminalSession(project.directory, id, agent);
    if (!sessionId) throw refuse('이 터미널의 세션 ID를 확인할 수 없습니다');
    const options = { cwd: terminal.cwd, env: { ...pluginEnv(), CODEX_HOME: configDir } };
    const before = await readCodexConversation(options, sessionId);
    if (!stop && (before.thread.status?.type === 'active' || before.thread.turns?.at(-1)?.status === 'inProgress')) throw confirmation();
    const cwd = await workspace.resolve(before.thread.cwd).catch(() => null);
    if (!cwd) throw refuse('에이전트가 프로젝트 밖의 폴더에서 실행 중입니다');
    // Stop only this terminal's agent subtree; another Codex and the shell stay untouched.
    const currentTable = await processTable([terminal.native.pid]);
    const current = currentTable && terminalProcesses(currentTable)(terminal.native.pid);
    if (current?.agentPid !== found.agentPid || current.agent !== agent || current.ssh) throw refuse('전환을 준비하는 동안 터미널의 에이전트가 바뀌었습니다');
    if (await readTerminalSession(project.directory, id, agent) !== sessionId) throw refuse('전환을 준비하는 동안 대화가 바뀌었습니다');
    if (!stop && (!idle() || terminal.inputAt !== inputAt)) throw confirmation();
    const pids = new Set([found.agentPid]);
    for (let changed = true; changed;) { changed = false; for (const entry of currentTable) if (pids.has(entry.ppid) && !pids.has(entry.pid)) { pids.add(entry.pid); changed = true; } }
    for (const pid of [...pids].reverse()) { try { process.kill(pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
    for (let waited = 0; [...pids].some(alive) && waited < 3000; waited += 100) await new Promise(resolve => setTimeout(resolve, 100));
    if ([...pids].some(alive)) throw fault('CHAT_SWITCH_FAILED', '에이전트 종료를 확인하지 못했습니다. 터미널에서 종료한 뒤 다시 불러오세요.', 409);
    const events = (await readCodexConversation(options, sessionId)).events;
    await seedChat({ directory: project.directory, id: newId, events, meta: { agent, cwd, sessionId, configDir, addDirs: [] } });
    terminal.native.close(); project.terminals.delete(id);
    return { cwd, agent };
  }
  if (found.agent !== 'claude') throw refuse('이 에이전트의 세션을 아직 확인할 수 없습니다');
  if (terminal.status.status?.state === 'working') throw refuse(SWITCH_BLOCKED.turn);
  const pid = found.agentPid, dir = await accounts.agentFolder('claude', pid, project.root).catch(() => null);
  if (!dir) throw refuse('Claude 설정 폴더를 찾지 못했습니다');
  const busy = await claudeBusy(dir, pid).catch(() => ({ busy: true, kind: 'unknown' }));
  if (busy.busy) throw refuse(SWITCH_BLOCKED[busy.kind] ?? SWITCH_BLOCKED.unknown);
  let live;
  try { live = JSON.parse(await fs.readFile(path.join(dir, 'sessions', `${pid}.json`), 'utf8')); } catch { throw refuse('세션 상태 파일을 읽을 수 없습니다'); }
  if (live?.pid !== pid || !/^[0-9a-f-]{36}$/i.test(live.sessionId ?? '') || typeof live.cwd !== 'string') throw refuse('세션 정보가 올바르지 않습니다');
  // `claude -p --resume` finds the session by its folder, and the chat opens inside the project: both must hold before anything is ended.
  const cwd = await workspace.resolve(live.cwd).catch(() => null);
  if (!cwd) throw refuse('Claude가 프로젝트 밖의 폴더에서 실행 중입니다');
  // No transcript on disk (nothing said yet, or it moved): the chat simply opens empty instead of refusing.
  const file = await transcriptOf(dir, live).catch(() => null);
  process.kill(pid, 'SIGTERM');
  for (let waited = 0; alive(pid) && waited < 3000; waited += 100) await new Promise(resolve => setTimeout(resolve, 100));
  if (alive(pid)) { process.kill(pid, 'SIGKILL'); await new Promise(resolve => setTimeout(resolve, 300)); }
  if (alive(pid)) throw fault('CHAT_SWITCH_FAILED', 'Claude를 종료하지 못해 전환을 중단했습니다.', 500);
  if (file) await seedFromTranscript({ directory: project.directory, id: newId, file, sessionId: live.sessionId, configDir: dir === path.join(os.homedir(), '.claude') ? undefined : dir });
  else await seedChat({ directory: project.directory, id: newId, events: [], meta: { addDirs: [] } });
  terminal.native.close(); project.terminals.delete(id);
  return { cwd, agent: 'claude' };
}
// Where this project's `claude` keeps its history: the account its .envrc or running agent names, and always the default folder.
const cliConfigDirs = async project => [(await accounts('claude', project).catch(() => null))?.dir || defaultClaudeDir(), defaultClaudeDir()];
async function codexHistoryOptions(project, id) {
  const chat = project.chats.get(id), own = chat?.agent === 'codex' ? chat : null;
  const account = own?.accountId() ?? await startAccount(project, 'codex');
  const launch = launchOf('codex', account), env = chatEnv('codex')(account);
  if (launch.missing) throw fault('ACCOUNT_MISSING', '이 채팅의 Codex 계정을 사용할 수 없습니다.', 409);
  const configDir = own?.sessionRef().configDir ?? launch.folder ?? env.CODEX_HOME ?? process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
  return { cwd: project.runtime.workspace.root, env: { ...env, CODEX_HOME: launch.codexHome ?? configDir }, executableArgs: launch.args, configDir, account };
}
async function runningCodexTerminals(project) {
  const ids = await Promise.all([...project.terminals].flatMap(([id, terminal]) => !terminal.exited && !terminal.ssh && terminal.agent === 'codex' ? [readTerminalSession(project.directory, id, 'codex').catch(() => null)] : []));
  return new Set(ids.filter(Boolean));
}
async function feedbackRoute(action, input) {
  const id = () => text(input.id, '피드백 ID', 64);
  const image = () => {
    if (typeof input.data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(input.data)) throw fault('INVALID_INPUT', '이미지 데이터가 올바르지 않습니다.');
    return Buffer.from(input.data, 'base64');
  };
  switch (action) {
    case 'feedback/list': await importFeedback(); return { items: (await feedback.list()).map(withProgress), available: feedbackAvailability(), queue: await feedbackQueue.info(), progress: feedbackProgress?.info() ?? { off: true } };
    case 'feedback/get': return withProgress(await feedback.get(id()));
    // The person looked at an item's news (opened it); and "check now" from the list.
    case 'feedback/seen': return withProgress(await feedback.markSeen(id()));
    case 'feedback/refresh': return { ...(await feedbackProgress?.refresh()), ...(feedbackProgress?.info() ?? { off: true }) };
    case 'feedback/create': return feedback.create({ title: input.title, body: input.body, types: input.types });
    case 'feedback/update': return feedback.update(id(), { title: input.title, body: input.body, types: input.types, reviewed: input.reviewed });
    case 'feedback/delete': return feedback.remove(id());
    case 'feedback/image/add': return feedback.addImage(id(), image(), input.mime);
    case 'feedback/image/replace': return feedback.replaceImage(id(), input.name, image());
    case 'feedback/image/restore': return feedback.restoreImage(id(), input.name);
    case 'feedback/image/remove': return feedback.removeImage(id(), input.name);
    case 'feedback/image/move': return feedback.moveImage(id(), input.name, input.to);
    case 'feedback/ai-draft': return feedbackAiDraft(id(), input);
    case 'feedback/submit': return feedbackSubmit(id());
    case 'feedback/unqueue': return feedbackQueue.cancel(id());
    case 'feedback/status': return feedbackAvailability();
    default: throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
  }
}
// What the internal project (the orchestrators' home) answers: its chats' conversation, and nothing that touches a folder or a shell.
const INTERNAL_ACTIONS = new Set(['snapshot', 'chat/open', 'chat/history', 'chat/blocks', 'chat/media', 'chat/tool-output', 'chat/spend', 'chat/retry', 'chat/send', 'chat/btw', 'chat/btw-cancel',
  'chat/cancel-steer', 'chat/interrupt', 'chat/stop-task', 'chat/approve', 'chat/allow-blocked', 'chat/set', 'chat/rename', 'chat/reset', 'chat/autocompact', 'chat/idlecompact', 'chat/limit', 'chat/limit-resume', 'chat/rotation', 'chat/mcp', 'chat/warm', 'chat/models', 'chat/model-catalog', 'chat/commands',
  'chat/watch', 'chat/unwatch']);
// The editor's file: a project-relative path, or (the window only) the absolute path of a file outside the project that "ADE에서 열기" put in a tab of this project.
// The outside file is read and saved through a workspace of its own folder, so the project's rules (no .git, no links out of the folder) still hold for it.
function editorFile(workspace, requested, plugin) {
  if (plugin !== null || typeof requested !== 'string' || !path.isAbsolute(requested)) return [workspace, requested];
  const target = outsideTarget(workspace.root, requested), relative = path.relative(workspace.root, target);
  if (relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) return [workspace, relative];
  return [new LocalWorkspace(path.dirname(target)), path.basename(target)];
}
// `plugin`: the plugin whose workspace session asked (none for the window). The phone and other devices reach the app through the built-in remote plugin; what they send is the user's own.
async function route(action, input, project, plugin = null) {
  if (action.startsWith('verify/plugins/') && verifyPlugins) return verifyPlugins.route(action.slice('verify/plugins/'.length), input);
  if (action === 'system/info') return systemInfo();
  // The open chats the agent bus (a built-in plugin) can address: this project's, or every open project's.
  // Grok Build has no auto/bypass mode of its own; its Run Everything switch (every permission request is allowed) is what bypassPermissions means for the bus.
  if (action === 'chat/peers') {
    const scope = input.scope === 'all' ? [...projects.values()] : project ? [project] : [];
    // `closed` (the bus): the newest chats that are not open, too. A Claude chat's cache is taken to have run out an hour after it was last used, so the
    // bus asks before it wakes an old conversation (bus.mjs coldMinutes) without opening it first.
    const closed = input.closed === true && plugin === 'agent-bus' ? (await Promise.all(scope.filter(item => !item.internal).map(async item => (await closedChats({ directory: item.directory, open: id => item.chats.has(id) }))
      .map(({ updatedAt, ...chat }) => ({ ...chat, projectId: item.id, project: path.basename(item.root), status: 'closed', lastUsedAt: updatedAt, lastUser: null, lastUsers: [], ...(chat.agent === 'claude' && { cache: { at: updatedAt, ttl: 3600 } }) }))))).flat() : [];
    // The sidebar tab that holds each chat (a chat's id is its pane's id), from the saved layout: tabId lets an agent use a tab id where it would use a chat id.
    const open = await Promise.all(scope.flatMap(item => [...item.chats.entries()].filter(([, chat]) => !besides(chat)).map(async ([id, chat]) => {
      const state = chat.state(), tab = tabOf(item, id);
      // For its orchestrator's own message to a runner, which quotes the user on that runner's work only (orchestration/words.js).
      const taskWords = chat.role?.() === 'runner' ? await orchRunners.quotesFor(chat.orch(), id).catch(() => []) : undefined;
      return { ...(taskWords && { taskWords }), id, ...(tab && { tabId: tab.id, ...(tab.title && { tabTitle: tab.title }) }), projectId: item.id, project: path.basename(item.root), agent: chat.agent, sessionId: state.sessionId || '', title: state.chatTitle || '', status: state.status, cwd: chat.cwd, permissionMode: chat.agent === 'grok' && state.runEverything === true ? 'bypassPermissions' : state.permissionMode, lastUser: chat.lastUserInstruction?.() ?? null, lastUsers: chat.recentUserInstructions?.() ?? [] };
    })));
    return [...open, ...closed];
  }
  // The bus opens a closed chat again to deliver a message to it: it comes back as a tab, without moving the user to it.
  if (action === 'chat/wake') {
    if (plugin !== 'agent-bus' || !project) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    return wakeChat(project, text(input.id, '채팅 ID', 128));
  }
  // The orchestration mode's tools (docs/ORCHESTRATOR.md), asked by the built-in orchestrator plugin for the chat that called it. The chat's role
  // (and the orchestrator it belongs to) is read from the chat's own record here, never taken from the plugin or the agent: a chat with no role
  // gets no tools, and a call is checked again.
  if (action === 'orch/tools' || action === 'orch/tool') {
    if (plugin !== 'orchestrator') throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    const self = input.self && typeof input.self === 'object' ? input.self : {};
    const chat = projects.get(String(self.projectId ?? ''))?.chats.get(String(self.chatId ?? ''));
    // The ids alone prove nothing (every chat reaches the same endpoint): only a call that carries this chat's own key is this chat's.
    const own = chat && chatKeys.valid(String(self.projectId), String(self.chatId), self.key);
    const caller = { projectId: String(self.projectId ?? ''), chatId: String(self.chatId ?? ''), role: own ? chat.role() : '', orch: own ? chat.orch() : '' };
    if (action === 'orch/tools') return { tools: toolsFor(caller.role) };
    return callTool(caller, text(input.name, '도구 이름', 64), input.args && typeof input.args === 'object' ? input.args : {});
  }
  if (action.startsWith('orch/')) {
    if (!orchOn) {
      if (action === 'orch/state') return { off: true, homeId: '', orchestrators: [], settings: orchSettings };
      throw fault('ORCH_OFF', '오케스트레이터 V1 플러그인이 꺼져 있습니다.', 409);
    }
    return orchRoute(action, input, plugin);
  }
  // A running `ade` step calls ADE control or the agent bus with an id this server signed (schedCallTool): those plugins ask here who it is.
  if (action === 'sched/caller') {
    if (plugin !== 'ade-control' && plugin !== 'agent-bus') throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    const projectId = String(input.projectId ?? ''), chatId = String(input.chatId ?? ''), found = chatKeys.valid(projectId, chatId, input.key) ? schedExecutor.caller(chatId) : null;
    if (!found) throw fault('NOT_A_CHAT', 'This call does not come from a running scheduler step.', 403);
    return { id: chatId, projectId, agent: 'scheduler', title: found.workflow.name };
  }
  if (action.startsWith('sched/')) return schedRoute(action, input, plugin);
  // 새 작업 보내기: the user's own requests, from a window or their device.
  if (action.startsWith('task/') && plugin !== null && plugin !== DEVICE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
  // The desk (desk/): the user's own requests, from a window or from their device through the built-in remote plugin.
  if (action.startsWith('desk/')) { if (plugin !== null && plugin !== DEVICE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404); return deskHost.route(action, input); }
  // What the project's next new chat would start on, per agent, read without opening the project: the CLI's own settings for Claude and Codex, the project's
  // last pick (last-picks.json) for Grok Build. A folder that is gone is said here,
  // before anything is typed. The id comes from the open project or the recent list, never from the caller.
  if (action === 'task/picks') {
    const root = text(input.root, '프로젝트 경로', 4096);
    if (!(await fs.stat(root).then(info => info.isDirectory(), () => false))) throw fault('NOT_FOUND', '프로젝트 폴더가 없습니다.', 404);
    const id = [...projects.values()].find(item => !item.internal && item.root === root)?.id ?? (await readJson(path.join(dataRoot, 'recent.json'), []).catch(() => [])).find(item => item?.root === root)?.id;
    const all = typeof id === 'string' && /^[\w-]{1,128}$/.test(id) ? await readJson(path.join(dataRoot, id, 'last-picks.json'), {}).catch(() => ({})) : {};
    const clean = value => typeof value === 'string' && value.length <= 200 ? value : null;
    await agentSettings.refresh('codex').catch(() => {});
    const own = { claude: await readClaudeDefaults(cliFolder('claude', { env: accountEnvironment() }).folder, root, accountEnvironment()).catch(() => null), codex: agentSettings.values('codex'), grok: all?.grok };
    return { picks: Object.fromEntries(TASK_AGENTS.map(agent => [agent, { model: clean(own[agent]?.model), effort: clean(own[agent]?.effort) }])) };
  }
  // Started now, or kept as waiting (the cap, older tasks first) or failed (its reason and text stay): { state, id, … }. The windows hear `task/changed`.
  if (action === 'task/send') return taskQueue.submit(input);
  if (action === 'task/list') return { tasks: await taskQueue.list() };
  // 지금 시작 (past the cap, once; a failed task tries again), 취소, and the text of one that has not started.
  if (action === 'task/start') return taskQueue.startNow(text(input.id, '작업 ID', 128));
  if (action === 'task/cancel') return taskQueue.cancel(text(input.id, '작업 ID', 128));
  if (action === 'task/edit') return taskQueue.edit(text(input.id, '작업 ID', 128), input.text);
  if (action === 'recent/remove') {
    const root = text(input.root, '프로젝트 경로');
    return registryWrite(async () => {
      const file = path.join(dataRoot, 'recent.json'), recent = await readJson(file, []);
      const next = recent.filter(item => item.root !== root);
      await writeJson(file, next); readWatch.touch('projects'); tellProjectLists();
      return next;
    });
  }
  if (action === 'recent/pin') {
    return registryWrite(async () => {
      const file = path.join(dataRoot, 'recent.json'), recent = await readJson(file, []);
      const next = trimRecent(recent.map(item => item.root === input.root ? (input.pinned ? { ...item, pinned: true } : { id: item.id, root: item.root, ...(item.openedAt && { openedAt: item.openedAt }) }) : item));
      await writeJson(file, next); readWatch.touch('projects'); tellProjectLists();
      return next;
    });
  }
  if (action === 'project/clone') return snapshot(await cloneProject(input, plugin === null || plugin === DEVICE));
  if (action === 'project/create') return snapshot(await createProject(input, plugin === null || plugin === DEVICE));
  if (action === 'dialog/folder') return chooseFolder(input);
  if (action === 'perf/counters' && perfCounters) return perfCounters.snapshot({ reset: input?.reset === true });
  if (action === 'wakatime/status') return wakatime.status();
  if (action === 'wakatime/config') return wakatime.writeConfig(input);
  // The older single-key setting: still answers (plugins, an older page) and still takes the cache lifetime. It never touches a chat.
  if (action === 'agent-keys/status') return { ...agentKeys.legacyStatus(), cacheTtl: agentSettings.values('claude').cacheTtl };
  if (action === 'agent-keys/config') {
    if (input?.cacheTtl !== undefined) await setCacheTtl(input.cacheTtl);
    if (typeof input?.key === 'string' && input.key.trim()) { const added = await agentKeys.addKey(input.agent, { key: input.key }); if (input.use !== false) await agentKeys.setDefault(input.agent, added.id); }
    else if (input?.use === false && input.agent) await agentKeys.setDefault(input.agent, agentKeys.loginId(input.agent));
    accountsChanged();
    return { ...agentKeys.legacyStatus(), cacheTtl: agentSettings.values('claude').cacheTtl };
  }
  if (action.startsWith('agent-accounts/')) return agentAccountAction(action, input);
  // The settings ADE shares with the CLIs (agent-settings.js). They decide what agents may do without asking, so only the window and the user's own device reach them, never another plugin.
  if (action.startsWith('agent-settings/')) {
    if (plugin !== null && plugin !== DEVICE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    if (action === 'agent-settings/status') { await agentSettings.refresh(); return agentSettings.status(); }
    if (action === 'agent-settings/set') return agentSettings.set(input.agent, input.values);
    if (action === 'agent-settings/trust') return agentSettings.trust({ server: input.server, ...(input.tool !== undefined && { tool: input.tool }) }, input.on === true);
  }
  if (action === 'usage/status') {
    if (verifyUsage) return verifyUsage(input.provider);
    // `chatId`: the status bar's focused chat. Its folder is where that chat's headers were stored; `account` alone is one account by id
    // (Settings). Neither: the login of the folder the project's terminals use.
    const chat = typeof input.chatId === 'string' ? project?.chats.get(input.chatId) : undefined;
    const account = typeof input.account === 'string' ? input.account : chat?.accountId?.() ?? undefined;
    const reading = await usage.status(input.provider, { force: input.force === true, project, account, dir: chat?.usageDir?.() });
    void ledger.observeSnapshot(reading).catch(() => {});
    // A terminal has no account of its own: the reading is of whoever is signed in in its folder, named like any account when it is one.
    const at = account ? null : agentKeys.inFolder(input.provider, reading.account?.dir || cliFolder(input.provider, { env: accountEnvironment() }).folder), who = at && agentKeys.get(input.provider, at.id);
    return who ? { ...reading, account: { ...reading.account, label: who.label, kind: who.kind, hint: who.hint, ...(who.identity?.org && { org: who.identity.org }) } } : reading;
  }
  if (action === 'usage/review') return ledger.review(input);
  if (action === 'usage/review/session') return ledger.session(input);
  if (action === 'usage/ledger/pending') return ledger.pending(input.limit);
  if (action === 'usage/ledger/ack') return ledger.ack(input.n);
  if (action === 'usage/ledger/import') return ledger.importRemote(input);
  if (action === 'agent/installed') return checkAgents();
  if (action.startsWith('feedback/')) return feedbackRoute(action, input);
  if (action === 'ide/list') return listIdes({ force: input.force === true });
  if (action === 'shell/list') { const shells = detectShells(); return { shells, default: resolveShell('', shells).id }; }
  if (action === 'home') return { path: os.homedir() };
  if (action === 'picker/parent') return defaultParent();
  if (action === 'github/accounts') return github.accounts();
  // `linked`: the repositories that are already projects here ({ 'owner/repo' lower case: [folder, ...] }), for the "already added" mark.
  if (action === 'github/repos') { const repos = await github.repos(text(input.account, 'GitHub 계정', 64), { force: input.force === true }); return { repos, linked: await github.linked(await knownProjectRoots()) }; }
  // The phone app (through the remote-access plugin) loads this UI from here and browses folders here: docs/REMOTE_UI.md.
  if (action === 'ui/manifest') return remoteUi.manifest(input);
  if (action === 'ui/file') return remoteUi.file(input);
  if (action === 'fs/folders') return listFolders(input, (await defaultParent()).path);
  if (action === 'recent') return readJson(path.join(dataRoot, 'recent.json'), []);
  if (action === 'project/open') {
    const attach = input.attach === true;
    const show = !attach && (plugin === DEVICE || (plugin === null && input.sidebar === true));
    const opened = await openProject(input.path, { show, remember: !attach });
    // A project may gain a repository after being saved under its folder id.
    if (attach && (plugin === null || plugin === DEVICE) && input.projectId && input.projectId !== opened.id) {
      await updateOpenProjects(list => {
        if (!list.some(entry => entry.id === input.projectId && entry.root === input.path)) return list;
        if (list.some(entry => entry.id === opened.id)) return list.filter(entry => entry.id !== input.projectId);
        return list.map(entry => entry.id === input.projectId ? { id: opened.id, root: opened.root } : entry);
      });
    }
    return snapshot(opened);
  }
  if (action === 'project/sidebar') {
    if (plugin !== null && plugin !== DEVICE) throw fault('FORBIDDEN', '연결된 기기에서만 쓸 수 있는 요청입니다.', 403);
    const id = text(input.projectId, '프로젝트 ID', 128);
    if (input.op === 'hide') await opening(id)(() => hideProject(id));
    else if (input.op === 'move' && typeof input.after === 'boolean') {
      const targetId = text(input.targetId, '대상 프로젝트 ID', 128);
      await updateOpenProjects(list => {
        const entry = list.find(item => item.id === id);
        if (!entry || id === targetId || !list.some(item => item.id === targetId)) return list;
        const next = list.filter(item => item.id !== id);
        next.splice(next.findIndex(item => item.id === targetId) + Number(input.after), 0, entry);
        return next.every((item, index) => item === list[index]) ? list : next;
      });
    } else throw fault('INVALID_INPUT', '지원하지 않는 사이드바 작업입니다.');
    return {};
  }
  // The version this server runs and the one installed on disk: they differ after an update was applied to the files but the app was not restarted.
  if (action === 'app/version') return { running: appVersion, restart: restartVersion(appVersion, await installedVersion(appPackageFile)) };
  if (action === 'app/tip') return { claimed: await claimTip(input.id, input.version) };
  // The orchestration screens plugins add (API v5, plugin-ui.js): the list for the view switch, and one screen's files for its frame.
  if (action === 'plugins/ui') return { screens: pluginUi.list() };
  if (action === 'plugins/ui-files') return pluginUi.files(input);
  // The pages plugins add to the scheduler (API v6, plugin-page-frame.js): the list for its sidebar, one page's files, what the page asks of the
  // scheduler (only what its plugin declared) and what it sends its plugin's process. A window of this PC, or a person's device (pluginApi): a page's frame has no network.
  if (action === 'plugins/pages') return { pages: pluginPages.list() };
  if (action === 'plugins/page-files') return pluginPages.files(input);
  if (action === 'plugins/page-api') return pageApi(input);
  if (action === 'plugins/page-post') {
    const id = String(input.id ?? '');
    if (!pluginScreen(id, input.panel)) throw fault('PLUGIN_UI_UNAVAILABLE', '이 화면을 쓸 수 있는 플러그인이 없습니다.', 404);
    const size = JSON.stringify(input.data ?? null).length;
    if (size > 256 * 1024) throw fault('PAYLOAD_TOO_LARGE', '플러그인에 보낼 메시지가 너무 큽니다.', 413);
    toApp({ type: 'plugin/page', plugin: id, op: 'message', ...(input.panel !== undefined && { panel: input.panel, projectId: project?.id ?? '' }), ...(plugin === DEVICE && typeof input.device === 'string' && { device: input.device }), data: input.data ?? null });
    return {};
  }
  // The panels (API v7): the list for the launchers and open tabs, one panel's files, and what it keeps for a project. Its requests and messages are the page's above.
  if (action === 'plugins/panels') return { panels: pluginPanels.list(), waits: waitTools() };
  if (action === 'plugins/panel-files') return pluginPanels.files({ id: input.id, panel: String(input.panel ?? '') });
  if (action === 'plugins/panel-read') {
    const id = String(input.id ?? ''), kind = String(input.kind ?? '');
    if (!pluginScreen(id, String(input.panel ?? ''))) throw fault('PLUGIN_UI_UNAVAILABLE', '이 화면을 쓸 수 있는 플러그인이 없습니다.', 404);
    if (!READS.includes(kind)) throw fault('NOT_FOUND', '플러그인 패널에서 읽을 수 없는 목록입니다.', 404);
    if (!pluginGrants.get(id)?.read.includes(kind)) throw fault('FORBIDDEN', `플러그인이 plugin.json의 read에 ${kind}를 선언하지 않았습니다.`, 403);
    return { list: await readList(kind) };
  }
  if (action === 'plugins/panel-state') {
    const id = String(input.id ?? ''), panel = String(input.panel ?? '');
    if (!project || !pluginScreen(id, panel)) throw fault('PLUGIN_UI_UNAVAILABLE', '이 화면을 쓸 수 있는 플러그인이 없습니다.', 404);
    if (!Object.hasOwn(input, 'state')) return { state: await panelState.get(id, panel, project.id) };
    await panelState.set(id, panel, project.id, input.state);
    return {};
  }
  if (action === 'app/state') {
    if (input.state === undefined) return readJson(appStateFile, emptyAppState);
    if (plugin === DEVICE) throw fault('FORBIDDEN', '원격 기기에서는 전체 앱 상태를 저장할 수 없습니다.', 403);
    const saved = validateAppState(input.state);
    await registryWrite(async () => {
      const previous = await readJson(appStateFile, emptyAppState);
      const state = input.preserveProjects === true ? {
        ...saved, openProjects: previous.openProjects,
        activeProjectId: previous.openProjects.some(entry => entry.id === saved.activeProjectId) ? saved.activeProjectId : ''
      } : saved;
      if (previous.openProjects.some(item => !state.openProjects.some(next => next.id === item.id))) {
        await writeJson(path.join(dataRoot, 'app-state.prev.json'), previous);
      }
      await writeJson(appStateFile, state);
      applyAppState(state);
      if (JSON.stringify(previous.openProjects) !== JSON.stringify(state.openProjects)) tellProjectLists();
      const before = previous.settings ?? {}, byWindow = Object.fromEntries(Object.entries(state.settings ?? {}).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])));
      if (Object.keys(byWindow).length) for (const socket of clients) if (socket.who === DEVICE && socket.workspaceContract) send(socket, { type: 'settings/changed', settings: byWindow });
    });
    return {};
  }
  // The built-in ADE control plugin (apps/desktop/builtin-plugins/ade-control) reads and changes settings for an agent. A change lands in
  // app-state.json and reaches the open windows at once (`settings/changed`); settings that move trust or permissions are refused (ui-state.js).
  if (action === 'settings/get') return { settings: (await readJson(path.join(dataRoot, 'app-state.json'), {}))?.settings ?? {}, locked: [...SETTINGS_LOCKED] };
  // A remote device's general settings (the plugin allows it with control only): saved the way the PC window saves them; the open windows and the other devices hear it.
  if (action === 'app/settings') return { changed: await writeSettings(current => deviceSettingsPatch(current, input.settings, pluginRegistry.get(1).workspace.settingNames)) };
  if (action === 'settings/patch') return { changed: await writeSettings(current => patchSettings(current, input.settings)) };
  if (action === 'project/close') {
    if (plugin === DEVICE) throw fault('FORBIDDEN', '원격 기기에서는 사이드바에서만 프로젝트를 닫을 수 있습니다.', 403);
    if (!project || project.internal) throw fault('NOT_FOUND', '프로젝트를 찾을 수 없습니다.', 404);
    await closeProject(project, { force: input.force === true, keepRunners: true, hide: plugin === null });
    return {};
  }
  if (action === 'agent/update-check') return cliUpdater(input.agent).check(input.force === true);
  if (action === 'agent/update') return cliUpdater(input.agent).update();
  if (action === 'readiness') return cachedReadiness(project?.root || os.homedir(), input.force === true);
  // The settings pages (AI 툴, the orchestrators, the scheduler) pick a model for every project and ask for the list with none: what a chat in the home folder is offered.
  if (!project && action === 'chat/models' && input.projectId === undefined) project = { chats: new Map(), runtime: { workspace: { root: os.homedir() } } };
  if (!project) throw fault('NOT_FOUND', '프로젝트를 먼저 여세요.', 404);
  // ADE's own project (the orchestrators' home) holds chats and nothing else: no terminal, no file, no Git, no worktree, no shell command.
  if (project.internal && !INTERNAL_ACTIONS.has(action)) throw fault('FORBIDDEN', '이 프로젝트에서는 할 수 없는 작업입니다.', 403);
  if (action.startsWith('chat/worktree/')) return chatWorktreeRoute(action, input, project);
  const repo = action.startsWith('git/') ? selectedRepository(project, input) : null;
  const runtime = repo ? (action === 'git/worktree-setting' || action === 'git/worktree/integrate' ? repo.sourceRuntime : repositoryRuntime(project, repo)) : project.runtime;
  const workspace = runtime.workspace;
  switch (action) {
    case 'wakatime/activity': {
      if (!wakatime.enabled) return {};
      const at = Date.now();
      const folder = project.root, fallback = path.basename(folder);
      if (input.kind === 'file' || input.kind === 'focus' || input.kind === 'save') {
        const entity = await resolveWorkspaceFile(workspace, input.path);
        wakatime.record({ entity, folder, project: fallback, write: input.kind === 'save' }, at);
      } else if (input.kind === 'terminal' || input.kind === 'chat') {
        const source = input.kind === 'terminal' ? project.terminals.get(input.id) : project.chats.get(input.id);
        if (!source || source.exited) return {};
        wakatime.record({ entity: `MoonerADE ${input.kind === 'terminal' ? 'Terminal' : 'Chat'}`, entityType: 'app',
          folder, project: fallback, category: input.kind === 'chat' ? 'communicating' : 'coding' }, at);
      } else throw fault('INVALID_INPUT', '지원하지 않는 WakaTime 활동입니다.');
      return {};
    }
    case 'snapshot': return snapshot(project);
    // The PC window saves the whole layout (`ui`); a phone saves only the tabs (`ui/layout`: its drawers and focus are its own).
    // Whoever changes the tabs, every other device subscribed to the project hears it at once (`ui/changed`), so a tab or terminal
    // made on one side is on the other without a reload. `from` lets the sender skip its own echo.
    // The ADE control plugin runs one of the window's own commands for an agent, focuses a tab or pane first (`target`),
    // renames without the dialog (`title` on renameTab), or opens a project file (`openPath`, checked here before the window sees it).
    // Only the window showing this project acts on it, and only on commands in its own list (Workspace.tsx) plus openPath.
    case 'ui/command': {
      const command = text(input.command, '명령', 64);
      if (!/^[a-zA-Z][\w:-]{0,63}$/.test(command)) throw fault('INVALID_INPUT', '잘못된 명령입니다.');
      const detail = {};
      if (input.target !== undefined) {
        if (typeof input.target !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(input.target)) throw fault('INVALID_INPUT', '잘못된 탭 또는 pane입니다.');
        detail.target = input.target;
      }
      if (input.title !== undefined) {
        if (command !== 'renameTab') throw fault('INVALID_INPUT', '이름은 탭 이름 바꾸기에서만 지정할 수 있습니다.');
        if (typeof input.title !== 'string' || input.title.length > 200 || /[\u0000-\u001f]/.test(input.title)) throw fault('INVALID_INPUT', '탭 이름이 올바르지 않습니다.');
        detail.title = input.title;
      }
      // A chat the agent opens (new<agent>, split<agent>): in the background, on the model and effort it named.
      const opening = /^(?:new|split)(claude|codex)$/.exec(command);
      if (input.model !== undefined || input.effort !== undefined || input.background !== undefined) {
        if (!opening) throw fault('INVALID_INPUT', '모델과 Effort는 에이전트 채팅을 열 때만 지정할 수 있습니다.');
        if (input.model !== undefined) {
          if (typeof input.model !== 'string' || !/^[\w.\[\]-]{1,100}$/.test(input.model)) throw fault('INVALID_INPUT', '잘못된 모델입니다.');
          detail.model = input.model;
        }
        if (input.effort !== undefined) {
          if (!EFFORTS.includes(input.effort)) throw fault('INVALID_INPUT', '잘못된 Effort입니다.');
          detail.effort = input.effort;
        }
        if (input.background === true) detail.background = true;
      }
      if (command === 'openPath') {
        detail.path = await resolveProjectFile(workspace, input.path);
        const at = (value, name) => {
          if (value === undefined) return undefined;
          if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000) throw fault('INVALID_INPUT', `${name}은 1에서 1000000 사이의 정수여야 합니다.`);
          return value;
        };
        const line = at(input.line, '줄'), column = at(input.column, '열');
        if (line) detail.line = line;
        if (column) detail.column = column;
      } else if (input.path !== undefined || input.line !== undefined || input.column !== undefined) throw fault('INVALID_INPUT', '경로와 줄 번호는 파일을 열 때만 쓸 수 있습니다.');
      const watching = [...clients].filter(socket => socket.projects.has(project.id) && !socket.workspaceContract).length;
      if (!watching) throw fault('NO_WINDOW', '이 프로젝트를 연 MoonerADE 창이 없습니다.', 409);
      broadcast(project, { type: 'ui/command', command, ...(typeof input.arg === 'string' && { arg: input.arg.slice(0, 200) }), ...detail });
      return { delivered: watching, ...(detail.path && { path: detail.path }) };
    }
    case 'ui': case 'ui/layout': {
      const next = action === 'ui' ? validateUi(input.ui) : { ...project.state.ui, paneTabs: validateLayout(input.paneTabs) };
      const changed = JSON.stringify(next.paneTabs) !== JSON.stringify(project.state.ui.paneTabs);
      project.state.ui = next; await project.save();
      if (changed) broadcast(project, { type: 'ui/changed', paneTabs: next.paneTabs, ...(typeof input.clientId === 'string' && input.clientId.length <= 64 && { from: input.clientId }) });
      return {};
    }
    case 'git/status': {
      // This runs on every refresh, so the branch comes from the status header instead of separate git calls.
      // `git status` reads every file's metadata in the worktree. While neither the files nor git's own folder changed (gitReadKey), the last answer
      // stands, for at most 30 s: the watcher skips build/output folders, which a few repositories do track. An ADE worktree is keyed the same way.
      // --no-optional-locks: the read does not rewrite .git/index (which would look like a change to the watcher and to the next read).
      const read = await gitReadKey(project, workspace.root, Boolean(repo?.worktreeEnabled)), key = read.key;
      const last = project.gitStatus.get(workspace.root);
      if (key && last?.key === key && Date.now() - last.at < 30_000) return last.result;
      const output = await runtime.processes.exec('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--branch']);
      if (output.exitCode !== 0) throw new Error(output.stderr);
      const entries = output.stdout.split('\0'), changes = [];
      let header = '';
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index]; if (!entry) continue;
        if (entry.startsWith('## ')) { header = entry.slice(3); continue; }
        const status = entry.slice(0, 2), file = entry.slice(3);
        const original = /[RC]/.test(status) ? entries[++index] : undefined;
        changes.push({ status, path: file, original });
      }
      // Line counts change only with the working tree (which the project watcher sees) or with what status reports, so while
      // neither changed a recent count is reused and an idle poll costs one git process instead of two (or three).
      // Untracked files' line counts are kept the same way, so an idle poll reads none of them.
      const cached = project.gitStats.get(workspace.root);
      let stats, untracked;
      if (read.files && cached?.status === output.stdout && cached.files === read.files && Date.now() - cached.at < 30_000) ({ stats, untracked } = cached);
      else {
        const headDiff = await runtime.processes.exec('git', ['--no-optional-locks', '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--numstat', 'HEAD']);
        stats = headDiff.exitCode === 0 ? [headDiff.stdout] : [
          (await runtime.processes.exec('git', ['--no-optional-locks', '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--numstat'])).stdout,
          (await runtime.processes.exec('git', ['--no-optional-locks', '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--cached', '--numstat'])).stdout
        ];
        untracked = new Map();
        for (const change of changes.filter(item => item.status === '??')) {
          try {
            const content = await readText(workspace, change.path);
            untracked.set(change.path, content ? content.split('\n').length - Number(content.endsWith('\n')) : 0);
          } catch (error) {
            // An atomic save (<file>.tmp.<pid>.<hash>, then rename) can leave a temp file git lists as untracked but that is gone (or locked on Windows) when read: null drops it below.
            if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) untracked.set(change.path, null);
            else if (!['BINARY_FILE', 'UNSUPPORTED_FILE'].includes(error.code)) throw error;
          }
        }
        project.gitStats.set(workspace.root, { status: output.stdout, files: read.files, at: Date.now(), stats, untracked });
      }
      let additions = 0, deletions = 0;
      const perFile = new Map();
      for (const line of stats.join('\n').split('\n')) {
        const [added, deleted, file] = line.split('\t');
        if (/^\d+$/.test(added)) additions += Number(added);
        if (/^\d+$/.test(deleted)) deletions += Number(deleted);
        if (file && /^\d+$/.test(added) && /^\d+$/.test(deleted)) {
          const [a, d] = perFile.get(file) || [0, 0];
          perFile.set(file, [a + Number(added), d + Number(deleted)]);
        }
      }
      for (const change of changes) {
        const counts = perFile.get(change.path);
        if (counts) [change.added, change.deleted] = counts;
      }
      for (const change of changes) {
        const lines = change.status === '??' ? untracked.get(change.path) : undefined;
        if (lines != null) { additions += lines; change.added = lines; change.deleted = 0; }
      }
      const listed = changes.filter(change => change.status !== '??' || untracked.get(change.path) !== null);
      const result = { branch: branchFromHeader(header) ?? await currentBranch(runtime), changes: listed, clean: listed.length === 0, additions, deletions };
      if (key) project.gitStatus.set(workspace.root, { key, at: Date.now(), result });
      return result;
    }
    // The Git tool window: history graph, one commit, a file of a commit, and the operations its menus run.
    case 'git/log': {
      // The history window asks with the signature it holds. While nothing under .git or the files changed (gitReadKey), that answer
      // still stands: a poll gets `unchanged`, and opening the graph again gets the same commits, with no git process either way.
      const { key } = await gitReadKey(project, workspace.root, Boolean(repo?.worktreeEnabled));
      const last = project.gitLogs?.get(workspace.root);
      const fresh = Boolean(key && last?.key === key && last.limit === input.limit && last.full && Date.now() - last.at < 30_000);
      if (fresh && typeof input.signature === 'string' && last.full.signature === input.signature) return { unchanged: true, signature: last.full.signature, state: last.full.state };
      if (fresh && typeof input.signature !== 'string') return last.full;
      const value = await readLog(runtime, input);
      if (key && !value.unchanged) (project.gitLogs ??= new Map()).set(workspace.root, { key, limit: input.limit, at: Date.now(), full: value });
      else if (key && value.unchanged && last?.full?.signature === value.signature) (project.gitLogs ??= new Map()).set(workspace.root, { ...last, key, at: Date.now() });
      return value;
    }
    case 'git/paths': return pathCommits(runtime, input);
    case 'git/commit-details': return commitDetails(runtime, input);
    case 'git/commit-file': return commitFile(runtime, input);
    case 'git/compare': return compareFiles(runtime, input);
    case 'git/patch': return commitPatch(runtime, input);
    case 'git/op': return project.mutation(() => runOperation(runtime, input));
    case 'git/branches': {
      const result = await runtime.processes.exec('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
      if (result.exitCode !== 0) throw new Error(result.stderr);
      return { branches: result.stdout.split('\n').filter(Boolean) };
    }
    case 'git/checkout': return project.mutation(async () => {
      const branch = text(input.branch, '브랜치', 256);
      if (branch.startsWith('-')) throw fault('INVALID_INPUT', '브랜치 이름이 올바르지 않습니다.');
      const result = await runtime.processes.exec('git', ['switch', branch, '--']);
      if (result.exitCode !== 0) throw new Error(result.stderr.trim() || '브랜치 전환 실패'); return {};
    });
    case 'git/worktree-setting': return project.mutation(async () => {
      if (!repo || typeof input.enabled !== 'boolean') throw fault('INVALID_INPUT', '저장소 worktree 설정을 확인하세요.');
      if (input.enabled === repo.worktreeEnabled) return {};
      if (input.enabled) await repoWorktree(project, repo);
      else {
        const status = await createLocalRuntime({ root: repo.worktreePath, ptyFactory }).git.status();
        if (!status.clean) throw fault('WORKTREE_DIRTY', 'worktree 변경을 먼저 커밋하거나 통합하세요.', 409);
        await repo.sourceRuntime.git.removeWorktree(repo.worktreePath);
      }
      repo.worktreeEnabled = input.enabled;
      project.state.gitRepositories[repo.id] = { worktreeEnabled: input.enabled };
      await project.save();
      await syncGitWatch(project); gitChanged(project);
      return {};
    });
    case 'git/worktree/integrate': return project.mutation(async () => {
      if (!repo?.worktreeEnabled || input.confirm !== repo.branch) throw fault('INVALID_INPUT', '통합할 worktree 브랜치를 확인하세요.');
      const worktreeStatus = await createLocalRuntime({ root: repo.worktreePath, ptyFactory }).git.status();
      if (!worktreeStatus.clean) throw fault('WORKTREE_DIRTY', 'worktree 변경을 먼저 커밋하세요.', 409);
      await repo.sourceRuntime.git.integrateWorktree(repo.branch);
      return {};
    });
    case 'terminal/open': {
      if (project.terminals.size + project.openingTerminals >= 32) throw fault('TERMINAL_LIMIT', '프로젝트당 최대 32개 터미널을 지원합니다.');
      if ([...projects.values()].reduce((sum, item) => sum + item.terminals.size + item.openingTerminals, 0) >= 128) throw fault('TERMINAL_LIMIT', '열린 프로젝트 전체에서 최대 128개 터미널을 지원합니다.');
      project.openingTerminals++;
      try {
        const handoff = input.restoreId && project.chats.get(input.restoreId);
        const cwd = handoff && input.agent === handoff.agent && input.path === handoff.cwd && handoff.state().status === 'idle' ? handoff.cwd : input.path ? await workspace.resolve(text(input.path, '경로')) : workspace.root;
        if (!(await fs.stat(cwd)).isDirectory()) throw fault('INVALID_INPUT', '폴더를 선택하세요.');
        const id = randomUUID();
        if (input.restoreId !== undefined && input.agent === undefined) throw fault('INVALID_INPUT', '복구할 에이전트를 지정하세요.');
        // The chosen shell may have been uninstalled since it was saved; resolveShell then falls back to the automatic pick.
        const shell = resolveShell(terminalShell).path;
        const sessionShell = await terminalSessionShell(project.directory, id, shell);
        if (input.args !== undefined && !validAgentArgs(input.args)) throw fault('INVALID_INPUT', '잘못된 실행 인자입니다.');
        const command = input.agent === undefined ? undefined : [await terminalAgentCommand(project.directory, id, input.agent, input.restoreId, sessionShell.tracked), input.args?.trim()].filter(Boolean).join(' ');
        // A chat handed to the terminal keeps its account: its key or token goes into the terminal's environment, a ChatGPT account its own CODEX_HOME.
        // (A Codex API key needs -c switches the terminal command does not carry; that terminal runs on the login of the Codex folder.)
        let accountEnv = {}, claudeTerminalHold = null;
        if (input.agent !== undefined && typeof input.account === 'string' && input.account !== CLI_ACCOUNT) {
          const launch = agentKeys.launch(input.agent, input.account);
          if (launch.missing) throw fault('ACCOUNT_MISSING', '이 채팅의 계정을 찾지 못했습니다.', 409);
          if (!launch.args.length) accountEnv = launch.env;
          if (launch.codexHome) {
            await ensureCodexHome({ home: launch.codexHome, source: typeof input.configDir === 'string' && path.isAbsolute(input.configDir) ? input.configDir : process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), link: launch.link });
            accountEnv = { ...accountEnv, CODEX_HOME: launch.codexHome };
          }
          if (launch.claudeHome) {
            const source = typeof input.configDir === 'string' && path.isAbsolute(input.configDir) ? input.configDir : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
            const until = Date.now() + RESERVE_MS;
            const picked = await claudeHomeSerial(async () => {
              const found = await claudeHomeFor({ home: launch.claudeHome, source, busy: claudeHomeBusy });
              await ensureClaudeHome({ home: found.home, source, stateFile: claudeStateFile(source) });
              claudeTerminalHold = { home: found.home, source, reserved: claudeHomeHolds.hold(found.home, source, () => Date.now() < until) };
              return found;
            });
            accountEnv = { ...accountEnv, CLAUDE_CONFIG_DIR: picked.home };
          }
        }
        // xterm handles ConEmu's OSC 9;4 progress; an inherited Windows Terminal identity suppresses Claude's reports.
        // node-pty sets TERM only off Windows; without it (and WT_SESSION) CLIs fall back to ASCII glyphs, e.g. Claude's `>` prompt instead of `❯`.
        // A terminal opened in one of the project's chat worktrees gets that worktree's ports (chat-worktree.js worktreePortEnv), like its agent.
        const ports = await worktreePortEnv(cwd, worktreeRoot(project.directory)).catch(() => ({}));
        const native = await runtime.terminal.open({ shell, cwd, args: sessionShell.args, env: { ConEmuANSI: 'ON', ...ports, WT_SESSION: '', TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'MoonerADE', ...pluginEnv(), ADE_PANE_ID: id, ADE_PROJECT_ID: project.id, // which pane and project a CLI agent runs in: a plugin's notice names them so its click opens this pane
           ...(typeof input.configDir === 'string' && path.isAbsolute(input.configDir) && input.configDir.length <= 1024 && !input.configDir.includes('\0') && { [input.agent === 'codex' ? 'CODEX_HOME' : input.agent === 'grok' ? 'GROK_HOME' : 'CLAUDE_CONFIG_DIR']: input.configDir }), ...accountEnv, ...sessionShell.env }, meta: { projectId: project.id, id, cwd, startedAt: Date.now() } });
        registerTerminal(project, id, native, cwd);
        if (claudeTerminalHold) { native.onExit(holdClaudeHome(claudeTerminalHold.home, claudeTerminalHold.source)); claudeTerminalHold.reserved(); }
        return { id, ...(command && { command }) };
      } finally { project.openingTerminals--; }
    }
    case 'terminal/close': {
      const terminal = project.terminals.get(input.id);
      terminal?.native.close(); project.terminals.delete(input.id); return {};
    }
    case 'chat/open': return project.chatOpen(async () => {
      const id = text(input.id, '채팅 ID', 128);
      if (input.agent !== undefined && !['claude', 'codex', 'cursor', 'grok'].includes(input.agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.');
      let chat = project.chats.get(id);
      // Start the picker probe alongside the replay. Reopening a chat with a catalog already in memory needs neither a probe nor a catalog update here.
      const modelList = input.modelPreview === true && input.agent === 'codex' && !chat?.state().capabilities.catalog.length ? agentModelProbe('codex', workspace.root) : null;
      // Cursor is no longer supported: a chat stored with it opens to be read, but a new one cannot be made.
      if (!chat && input.agent === 'cursor' && !(await fs.stat(path.join(chatFolder(project.directory, id), 'meta.json')).then(() => true, () => false))) throw fault('INVALID_INPUT', 'Cursor는 더 이상 지원하지 않아 새 채팅을 만들 수 없습니다.');
      if (!chat) {
        // A stored side chat opens whatever the count: its own chat limits how many it has.
        const side = [...project.chats.values()].some(open => open.sides().some(item => item.id === id));
        if (!side && tabChats(project) >= 16) throw fault('CHAT_LIMIT', '프로젝트당 최대 16개 채팅을 지원합니다.');
        project.openingChats++;
        try {
          const cwd = input.path ? await workspace.resolve(text(input.path, '경로')).catch(async error => (await projectWorktree(project, input.path)) ?? Promise.reject(error)) : workspace.root;
          if (!(await fs.stat(cwd)).isDirectory()) throw fault('INVALID_INPUT', '폴더를 선택하세요.');
          const agent = await storedAgent(project, id) ?? (input.agent === undefined ? 'claude' : input.agent), defaults = input.defaults && typeof input.defaults === 'object' ? input.defaults : {};
          // What was last picked in this project (the mode, the sandbox; Grok Build's model) wins over the default; openChatSession only applies it to a new chat, and only what the agent supports.
          // Claude's and Codex's model and effort come from no pick: a new chat starts on the default the user set (Settings, or the CLI's own /model), and what is
          // picked in a chat stays in that chat (chat/set).
          const last = (await readJson(path.join(project.directory, 'last-picks.json'), {}).catch(() => ({})))[agent];
          // A new chat starts on the account named here (the new-chat menu, or a plugin per job), else on the one Settings > AI 툴 names for new chats.
          // It is copied into the chat, which keeps it from then on whatever the setting becomes. `auth` ('login' | 'key') is the older way to name one.
          if (input.auth !== undefined && input.auth !== 'login' && input.auth !== 'key') throw fault('INVALID_INPUT', '잘못된 로그인 방식입니다.');
          if (input.account !== undefined && (typeof input.account !== 'string' || !(agentKeys.get(agent, input.account) || agentKeys.unnamed(agent, input.account)))) throw fault('NOT_FOUND', '계정을 찾지 못했습니다.', 404);
          const account = input.account ?? (input.auth === 'login' ? agentKeys.loginId(agent) : input.auth === 'key' ? agentKeys.keyId(agent) : await startAccount(project, agent));
          if (!account) throw fault('API_KEY_MISSING', 'API 키가 등록되어 있지 않습니다. 설정 → AI 툴에서 등록하세요.', 409);
          const auth = agentKeys.authOf(agent, account);
          // A model or effort asked for by name beats everything else (the last pick); only what this agent can apply.
          if (input.model !== undefined && (typeof input.model !== 'string' || !(agent === 'grok' ? /^[\w.\[\],=:-]{1,200}$/ : /^[\w.\[\]-]{1,100}$/).test(input.model))) throw fault('INVALID_INPUT', '잘못된 모델입니다.');
          if (input.effort !== undefined && (agent === 'grok' || !EFFORTS.includes(input.effort))) throw fault('INVALID_INPUT', '잘못된 Effort입니다.');
          const asked = { ...(input.model !== undefined && { model: input.model }), ...(input.effort !== undefined && { effort: input.effort }) };
          // A Bypass default needs a saved setting (the app's, or Claude's own default mode) or the project's last pick.
          const { modeAt, ...kept } = last && typeof last === 'object' ? last : {}, { permissionMode: sent, ...rest } = defaults, picked = { ...kept };
          if (agent !== 'grok') { delete picked.model; delete picked.effort; }
          if (agent === 'claude') { await agentSettings.refresh('claude'); if (!agentSettings.pickStands(modeAt)) delete picked.permissionMode; } // what the CLI saved a moment ago counts already
          const requestedMode = sent === 'bypassPermissions' && !defaultChatBypass ? undefined : sent;
          const start = agent === 'claude' && requestedMode === undefined ? { permissionMode: agentSettings.startMode(), modeFollows: picked.permissionMode === undefined } : {};
          // The project's "always start in a worktree" (worktree-setup.js), for every new chat opened here, a plugin's or a remote device's too, unless the
          // caller named `defaults.worktree` itself. A folder that is not a git repository just starts there.
          if (rest.worktree === undefined && await worktreeDefault(project.directory) === 'always' && await isRepository(cwd)) rest.worktree = true;
          const permissionMode = picked.permissionMode ?? requestedMode ?? start.permissionMode;
          chat = await openChat(project, id, { cwd, agent, defaults: { ...start, ...rest, ...picked, permissionMode, allowBypass: permissionMode === 'bypassPermissions', ...asked, auth, account, ...((input.account !== undefined || input.auth !== undefined) && { accountPicked: true }) } });
          // A plugin asks for the chat to be shown: windows with this project open add it as a tab (`background`: without moving to it).
          if (input.show === true) broadcast(project, { type: 'plugin/chat', id, agent, cwd, ...(input.background === true && { background: true }) });
        } finally { project.openingChats--; }
      }
      // A side chat that was answering when the app went away left its agent running (chat.js detach). No pane may be showing it, so its chat takes it back.
      for (const side of chat.sides()) if (!project.chats.has(side.id) && await fs.stat(path.join(chatFolder(project.directory, side.id), 'live.json')).then(() => true, () => false)) await openChat(project, side.id, { cwd: chat.cwd, agent: side.agent ?? chat.agent }).catch(() => {});
      void roleWork.opened(project.id, id).catch(() => {});
      if (readingSchedulerChat(project.id, id)) await chat.forceSchedulerCompact();
      if (input.agent !== undefined && chat.agent !== input.agent && !ownAgent(chat)) throw fault('INVALID_INPUT', '저장된 대화의 에이전트가 다릅니다.');
      if (chat.agent === 'codex' && modelList?.result && !chat.state().capabilities.catalog.length) {
        const { models, catalog } = modelList.result;
        chat.loadCatalog(catalog, models['']);
      }
      // `outline`: a device that saves data asks for the newest turns only (the older ones come with `chat/history` as it scrolls up).
      return { id, agent: chat.agent, user: os.userInfo().username, ...(input.outline === true && !input.since ? chat.page() : chat.replay(input.since, { slim: input.slim === true })) };
    });
    case 'chat/history': {
      const chat = project.chats.get(text(input.id, '채팅 ID', 128));
      if (!chat) throw fault('NOT_FOUND', '채팅이 없습니다.', 404);
      if (!Number.isSafeInteger(input.before)) throw fault('INVALID_INPUT', '잘못된 위치입니다.');
      return chat.page({ before: input.before, budget: 4000 });
    }
    case 'chat/blocks': {
      const chat = project.chats.get(text(input.id, '채팅 ID', 128));
      if (!chat) throw fault('NOT_FOUND', '채팅이 없습니다.', 404);
      if (!Array.isArray(input.messages) || input.messages.length > 200 || input.messages.some(item => typeof item !== 'string')) throw fault('INVALID_INPUT', '잘못된 메시지 목록입니다.');
      return { events: chat.messages(input.messages) };
    }
    // A picture or video the chat shows, for a remote device that cannot reach /chat-media (remote-media.js).
    case 'chat/media': {
      const id = text(input.id, '채팅 ID', 128), wanted = text(input.path, '미디어 경로', 4096), chat = project.chats.get(id);
      return remoteMedia.read(await (chat ? openChatMedia(chat, wanted) : openClosedChatMedia(project.directory, id, wanted)), input);
    }
    // A picture or video file of the project (the media tab), for a remote device that cannot reach /project-media. The remote plugin only.
    case 'project/media': return remoteMedia.read(await openProjectMedia(project.runtime.workspace, text(input.path, '미디어 경로', 4096)), input);
    // The whole text of one tool result or `!` run, or its first `limit` characters: what a remote device's card asks for when it is opened (lazy-output.js).
    // `input`: the call's whole input too (a card opened on a device that got only its summary); `limit: 0` asks for the sizes alone.
    // `max`: the card is only on screen, not opened: an answer with more text or input than this is `skipped`.
    case 'chat/tool-output': {
      const chat = project.chats.get(text(input.id, '채팅 ID', 128)), ref = text(input.ref, '도구 ID', 256);
      const found = chat?.output(ref), whole = input.input === true ? chat?.toolInput(ref) : null;
      if (!found && !whole) throw fault('NOT_FOUND', '이 출력은 더 이상 기록에 없습니다.', 404);
      const limit = Math.min(Number.isSafeInteger(input.limit) && input.limit >= 0 ? input.limit : Infinity, MAX_REPLY);
      if (Number.isSafeInteger(input.max) && input.max >= 0 && (Object.values(found ?? {}).some(value => Math.min(value.length, limit) > input.max) || (whole && JSON.stringify(whole).length > input.max))) return { skipped: true };
      return { ...Object.fromEntries(Object.entries(found ?? {}).flatMap(([name, value]) => [[name, head(value, limit)], [`${name}Size`, value.length]])), ...(whole && { input: whole }) };
    }
    case 'chat/sessions': return listChatSessions({ directory: project.directory, agent: input.agent ?? 'claude', exclude: input.exclude });
    // Conversations from the plain `claude` CLI in this project (Claude only: its transcript is the one format ADE reads).
    // Session statistics prefer Claude's transcript and fall back to ADE's retained events.
    case 'chat/stats': case 'chat/spend': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      const ref = chat.sessionRef();
      const since = (Array.isArray(input.since) ? input.since : []).map(Number).filter(Number.isFinite);
      // chat/spend: what this chat consumed from the given times on (each plan window's start).
      // Claude: dollars from its transcript, subagent files included. Codex and Grok Build: token weight from the usage events ADE stored.
      if (action === 'chat/spend' && ref.agent !== 'claude') return { spent: await chat.spendSince(since) };
      if (ref.agent !== 'claude') {
        const stats = chat.stats();
        return { ...stats, report: buildSessionReport(stats) };
      }
      if (!ref.sessionId) throw fault('NOT_FOUND', '아직 시작하지 않은 대화입니다. 메시지를 한 번 보낸 뒤 열어 보세요.', 404);
      const dirs = [...new Set([ref.configDir, ...await cliConfigDirs(project)].filter(Boolean))];
      const files = await sessionFiles({ sessionId: ref.sessionId, configDirs: dirs, cwds: [...new Set([ref.cwd, ref.worktreePath, workspace.root].filter(Boolean))] });
      if (!files.length) {
        if (action === 'chat/stats') {
          const stats = chat.stats();
          if (stats.turns || stats.requests) return { ...stats, report: buildSessionReport(stats) };
        }
        throw fault('NOT_FOUND', '이 세션의 기록 파일을 찾지 못했습니다. (/clear 했거나 CLI가 기록을 지웠을 수 있습니다)', 404);
      }
      const base = await readSessionStats(files, action === 'chat/spend' ? since : [], ref.costUsd);
      if (action === 'chat/spend') return { spent: base.spentSince };
      const stats = withSubagents(base, chat.storedEvents());
      const totals = chat.addUsageTotals(stats);
      return { sessionId: ref.sessionId, ...totals, report: buildSessionReport(totals) };
    }
    // Meter per 1%p learned for the Plan Usage share (dollars for Claude, token weight for Codex and Grok Build). Kept with the app data: the page's origin changes with every launch's port, so localStorage cannot hold it.
    case 'usage/k': {
      const file = path.join(dataRoot, 'usage-k.json'), all = await readJson(file, {}).catch(() => ({}));
      const { key, usd, dUtil } = input;
      // A turn's pair counts only when no other chat of the agent worked between its two readings (usage-turns.js); the plan's change would hold their use too.
      const solo = input.id === undefined || project.chats.get(input.id)?.soloTurn(Number(input.from), Number(input.to)) === true;
      if (solo && typeof key === 'string' && key.length <= 128 && Number.isFinite(usd) && Number.isFinite(dUtil) && usd > 0 && dUtil >= 0) {
        all[key] = { usd: (all[key]?.usd ?? 0) + usd, dUtil: (all[key]?.dUtil ?? 0) + dUtil };
        await writeJson(file, all).catch(() => {});
      }
      return all;
    }
    case 'chat/cli-sessions': {
      if (input.agent !== 'codex') return listCliSessions({ directory: project.directory, cwd: workspace.root, configDirs: await cliConfigDirs(project) });
      const [history, kept, running] = await Promise.all([codexHistoryOptions(project, input.id), listChatSessions({ directory: project.directory, agent: 'codex' }), runningCodexTerminals(project)]);
      const { results } = await codexCliConversations(history, { known: kept.map(chat => chat.sessionId), running, resolveCwd: cwd => workspace.resolve(cwd).catch(() => null) });
      return results;
    }
    // The words of the conversations themselves (chat-search.js); the window's title filter needs no call.
    case 'chat/search': {
      const agent = input.agent ?? 'claude';
      const stored = searchChats({ directory: project.directory, agent, query: input.query, exclude: input.exclude, cwd: workspace.root, configDirs: agent === 'claude' ? await cliConfigDirs(project) : [] });
      const query = typeof input.query === 'string' ? input.query.trim() : '';
      if (agent !== 'codex' || query.length < 2 || query.length > 200) return stored;
      const native = Promise.all([codexHistoryOptions(project, input.exclude), listChatSessions({ directory: project.directory, agent }), runningCodexTerminals(project)]).then(([history, kept, running]) =>
        codexCliConversations(history, { query, known: kept.map(chat => chat.sessionId), running, resolveCwd: cwd => workspace.resolve(cwd).catch(() => null) })).catch(() => ({ results: [], partial: true }));
      const [ade, cli] = await Promise.all([stored, native]);
      const results = [...ade.results, ...cli.results].sort((a, b) => b.updatedAt - a.updatedAt);
      return { results: results.slice(0, 40), partial: ade.partial || cli.partial || results.length > 40 };
    }
    case 'chat/import-cli': {
      const id = text(input.newId, '채팅 ID', 128), sessionId = input.sessionId;
      if (input.agent !== 'codex') return importCliSession({ directory: project.directory, id, sessionId, cwd: workspace.root, configDirs: await cliConfigDirs(project) });
      return project.chatOpen(async () => {
        const [history, kept, running] = await Promise.all([codexHistoryOptions(project, input.from), listChatSessions({ directory: project.directory, agent: 'codex' }), runningCodexTerminals(project)]);
        const existing = kept.find(chat => chat.sessionId === sessionId);
        if (existing) return { id: existing.id };
        if (running.has(sessionId)) throw fault('CHAT_SWITCH_UNSAFE', 'Codex 터미널에서 Chat 전환을 사용해 주세요.', 409);
        const { thread, events } = await readCodexConversation(history, sessionId);
        const cwd = typeof thread.cwd === 'string' && await workspace.resolve(thread.cwd).catch(() => null);
        if (!cwd || thread.ephemeral || thread.parentThreadId || thread.attachedToThreadId) throw fault('NOT_FOUND', '이 프로젝트에서 이어갈 수 있는 Codex 대화를 찾지 못했습니다.', 404);
        if (thread.status?.type === 'active' || (await runningCodexTerminals(project)).has(sessionId)) throw fault('CHAT_SWITCH_UNSAFE', 'Codex 터미널에서 Chat 전환을 사용해 주세요.', 409);
        await seedChat({ directory: project.directory, id, events, meta: { agent: 'codex', cwd, sessionId, configDir: history.configDir, account: history.account, addDirs: [], title: thread.name || undefined } });
        return { id, cwd };
      });
    }
    case 'chat/retry': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      await chat.retry();
      return {};
    }
    // Allow what auto mode blocked (the CLI's /permissions "Recently blocked"): for this chat only; retry also tells the agent to run it again.
    case 'chat/allow-blocked': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      if (plugin && chat.agent === 'codex') throw fault('FORBIDDEN', 'Codex에서 차단된 작업은 채팅에서 직접 승인해야 합니다.', 403);
      await chat.allowBlocked(input.toolUseIds, { retry: input.retry !== false });
      return {};
    }
    case 'chat/send': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      const images = Array.isArray(input.images) ? input.images : [];
      if (!chatImagesOk(images)) throw fault('INVALID_INPUT', `이미지는 ${MAX_CHAT_IMAGES}장 이하의 PNG/JPEG/GIF/WebP만 보낼 수 있습니다.`);
      // Small JPEG thumbnails the chat shows in the thread (the full images only go to the agent). Anything malformed is just dropped.
      const previews = chatPreviews(input.previews, images.length);
      // `by: 'ade'`: a canned request from the window (a button). It goes as the user's click but is not the user's own words,
      // so it is not quoted to other agents or listed as a request. A plugin is marked by the server whatever it says.
      chat.setInteractiveUi(input.interactiveUi, input.worktreeGuide);
      if (chat.role() === 'side') {
        const main = [...project.chats.values()].find(item => item.sides().some(side => side.id === input.id));
        try { chat.startSideAt(main?.sideSeed().side); } catch { /* the main chat was cleared meanwhile: the side chat begins with what it was opened on */ }
        await main?.nameSide(input.id, input.text);
      }
      const prompt = typeof input.text === 'string' ? pluginPrompt(input.text, pluginSlash, chat.state().slashCommands) : undefined;
      return await chat.send(input.text, images.map(({ mime, data }) => ({ mime, data })), { steer: input.steer === true, artifact: input.artifact === true, previews, clientMessageId: input.clientMessageId, ...(prompt && { prompt }), ...(plugin && plugin !== DEVICE ? { by: 'plugin' } : input.by === 'ade' && { by: 'ade' }) }) ?? {};
    }
    case 'chat/branch': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      await seedChat({ directory: project.directory, id: text(input.newId, '채팅 ID', 128), ...chat.branchSnapshot(input.uuid) });
      return {};
    }
    case 'chat/rewind': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      const files = await chat.rewind(input.uuid, { files: input.files === true });
      return files ? { files } : {};
    }
    // Turn snapshots (chat-snapshots.js): Rewind's file preview, undoing a file restore, and one file of a turn's change card for the diff tab.
    case 'chat/rewind-preview': case 'chat/rewind-undo': case 'chat/turn-file': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다. 채팅 탭을 연 뒤 다시 시도하세요.', 404);
      if (action === 'chat/rewind-preview') return chat.rewindPreview(input.uuid);
      if (action === 'chat/rewind-undo') return chat.undoFileRewind(input.seq, { preview: input.preview === true });
      const hash = value => typeof value === 'string' && /^[0-9a-f]{40,64}$/.test(value) ? value : null;
      if (!hash(input.to) || (input.from != null && !hash(input.from))) throw fault('INVALID_INPUT', '스냅샷이 올바르지 않습니다.');
      return chat.turnFile({ from: input.from ?? null, to: input.to, path: input.path, original: input.original });
    }
    // A side chat of this chat (chat-side.js): made here with the id the window gave it, then opened like any stored chat. The main chat may be working.
    case 'chat/side': return project.chatOpen(async () => {
      const chat = project.chats.get(input.id), id = text(input.newId, '채팅 ID', 128);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      if (chat.sides().filter(side => !side.helper).length >= SIDE_LIMIT) throw fault('CHAT_LIMIT', `사이드 채팅은 채팅마다 ${SIDE_LIMIT}개까지 열 수 있습니다. 쓰지 않는 것을 지우고 다시 시도하세요.`, 409);
      await seedChat({ directory: project.directory, id, events: [], meta: chat.sideSeed() });
      await chat.setSides(list => [...list, { id, agent: chat.agent }]);
      return { id };
    });
    case 'chat/side-close': return project.chatOpen(async () => {
      const chat = project.chats.get(input.id);
      if (!chat?.sides().some(side => side.id === input.sideId)) throw fault('NOT_FOUND', '사이드 채팅을 찾을 수 없습니다.', 404);
      await chat.setSides(list => list.filter(side => side.id !== input.sideId));
      roleWork.closed(project.id, input.id, input.sideId);
      await closeSide(project, input.sideId, true);
      return {};
    });
    // /btw works whatever the chat is doing: no idle check, the question runs in its own process.
    case 'chat/btw': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      const ok = value => typeof value === 'string' && /^[\w.\-\[\]=,]{1,80}$/.test(value) ? value : undefined; // a model/effort id, never free text
      return chat.btw(input.question, typeof input.btwId === 'string' ? input.btwId.slice(0, 80) : '', { model: ok(input.model), effort: ok(input.effort) });
    }
    // `!command` in the composer: the user's own shell command, run here as the local user. It returns at once; the thread's `shell` events carry the output.
    case 'chat/shell': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      return { id: chat.shell(input.command).id };
    }
    case 'chat/shell-skip': return { ok: project.chats.get(input.id)?.skipShell(input.runId, input.on === true) === true };
    case 'chat/shell-stop': return { stopped: project.chats.get(input.id)?.stopShell(input.runId) === true };
    case 'chat/btw-cancel': return { cancelled: project.chats.get(input.id)?.cancelBtw(input.btwId) === true };
    case 'chat/cancel-steer': return { cancelled: await project.chats.get(input.id)?.cancelSteer(typeof input.uuid === 'string' ? input.uuid : undefined) === true };
    case 'chat/interrupt': await Promise.all([project.chats.get(input.id)?.interrupt({ sendSteers: input.sendSteers === true }), roleWork.stopped(project.id, input.id)]); return {};
    case 'chat/stop-task': await project.chats.get(input.id)?.stopTask(String(input.toolUseId ?? '')); return {};
    case 'chat/approve': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      await chat.approve(text(input.requestId, '승인 ID', 200), { allow: input.allow === true, always: input.always === true, allowTool: input.allowTool === true, answers: input.answers, message: typeof input.message === 'string' ? input.message.trim().slice(0, 4000) || undefined : undefined, mode: typeof input.mode === 'string' ? input.mode : undefined });
      return {};
    }
    case 'chat/set': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      // A runner's extra folders stay inside its orchestrator's projects unless the user adds one in the window (orchestration/access.js).
      if (plugin && input.addDirs !== undefined && chat.role?.() === 'runner') { const own = await orchStore.config(chat.orch()); for (const dir of Array.isArray(input.addDirs) ? input.addDirs : []) await extraFolder(dir, { settings: orchSettings, config: own }); }
      await chat.set({ auth: input.auth, account: input.account, configOption: input.configOption, model: input.model, effort: input.effort, worktree: input.worktree, addDirs: input.addDirs, permissionMode: input.permissionMode, sandbox: input.sandbox, network: input.network, runEverything: input.runEverything });
      // Remembered per project and agent for the next new chat: the mode (bypassPermissions too), the sandbox and its network switch, and Run Everything (Grok
      // Build's bypass) as the user last set them, and Grok Build's model with its effort as a pair (a new model drops the old effort, like the chat itself
      // does; one the CLI rejects is forgotten on the next start). Claude's and Codex's model and effort have a default in Settings, the CLI's own: a pick here
      // is for this chat only. (Saved as the default, it silently changed what every new chat and a plain CLI start on.)
      const pick = {}, ok = value => typeof value === 'string' && value.length <= 200;
      if (ok(input.permissionMode)) { pick.permissionMode = input.permissionMode; pick.modeAt = Date.now(); }
      if (input.sandbox !== undefined) pick.sandbox = ok(input.sandbox) ? input.sandbox : null;
      if (input.network !== undefined) pick.network = input.network === true ? true : null;
      if (input.runEverything !== undefined) pick.runEverything = input.runEverything === true ? true : null;
      if (chat.agent === 'grok') {
        if (input.model !== undefined) { pick.model = ok(input.model) ? input.model : null; pick.effort = ok(input.effort) ? input.effort : null; }
        else if (input.effort !== undefined) pick.effort = ok(input.effort) ? input.effort : null;
      }
      await rememberPick(project, chat, pick);
      return {};
    }
    // 자동 계획 and the model for 계획서 전달 (chat-plan.js): kept in the chat, and remembered per project and agent for the next new chat.
    case 'chat/plan-flow': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      await chat.setPlanFlow({ autoPlan: input.autoPlan, planHandoff: input.planHandoff });
      if (!chat.role()) {
        const file = path.join(project.directory, 'last-picks.json'), all = await readJson(file, {}).catch(() => ({}));
        const merged = Object.fromEntries(Object.entries({ ...all[chat.agent], ...(input.autoPlan !== undefined && { autoPlan: input.autoPlan }), ...(input.planHandoff !== undefined && { planHandoff: input.planHandoff }) }).filter(([, value]) => value != null && value !== false));
        await writeJson(file, { ...all, [chat.agent]: merged }).catch(() => {});
      }
      return {};
    }
    case 'chat/chrome': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      await chat.setChrome(input.chrome);
      return {};
    }
    case 'chat/plan-handoff': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      await chat.handoffPlan(text(input.requestId, '승인 ID', 200));
      return {};
    }
    case 'chat/rename': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      // An orchestrator's chat (/rename, its tab's 이름 바꾸기) renames the orchestrator: one name, kept in the store (orchStore onTitle shows it here).
      if (chat.role?.() === 'orchestrator' && chat.orch?.()) { await orchStore.update(chat.orch(), { title: text(input.title, '이름', 200) }); orchChanged(); return { title: chat.state().chatTitle }; }
      return chat.rename(text(input.title, '이름', 200));
    }
    case 'chat/autocompact': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      return chat.setAutoCompact(text(input.value, '창 크기', 40));
    }
    // /idlecompact: this chat's choice (true, false, null = follow the setting). Without `value` it is only read.
    case 'chat/idlecompact': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      return 'value' in input ? chat.setIdleCompact(input.value) : chat.setIdleCompact();
    }
    // 제한 (status line button): this chat's limit. Without `limit` it is only read; null clears it.
    case 'chat/limit': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      return 'limit' in input ? chat.setLimit(input.limit) : chat.setLimit();
    }
    // The card over the composer after a plan limit (chat-resume.js): go on by itself at the reset (`on`), or at once (`now`).
    case 'chat/limit-resume': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      await chat.limitResume({ on: input.on, now: input.now === true }); return { ok: true };
    }
    // 여러 계정 돌려쓰기: this chat's choice (true, false, null = follow the setting). Without `value` it is only read.
    case 'chat/rotation': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      return 'value' in input ? chat.setRotation(input.value) : chat.setRotation();
    }
    // The account menu: the chat goes on with an account of another tool (chat-cross.js).
    case 'chat/account': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      if (!ROTATION_AGENTS.includes(input.agent) || typeof input.account !== 'string' || !agentKeys.get(input.agent, input.account)) throw fault('NOT_FOUND', '계정을 찾지 못했습니다.', 404);
      await chat.pickAccount({ agent: input.agent, account: input.account });
      return {};
    }
    case 'chat/mcp': {
      const chat = project.chats.get(input.id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      const str = value => typeof value === 'string' ? value : undefined;
      return chat.mcp({ action: str(input.action), server: str(input.server), enabled: input.enabled === true, url: str(input.url) });
    }
    case 'chat/warm': await project.chats.get(input.id)?.warm(); return {};
    case 'chat/reset': await project.chats.get(input.id)?.reset({ force: input.force === true }); await roleWork.ended(project.id, input.id); return {};
    case 'chat/close': {
      await crossings.get(input.id)?.catch(() => {}); // closed on its way to another tool: the session there is the one to end
      const chat = project.chats.get(input.id);
      // A runner shown in a tab: closing the tab only takes it off the screen. Its orchestrator parks or retires it (runner_close).
      if (chat?.role() === 'runner') return {};
      if (chat) {
        // Its side chats go with it: they end, and come back with it from the history (a forgotten chat takes them along).
        await roleWork.ended(project.id, input.id);
        for (const side of chat.sides()) await closeSide(project, side.id, input.forget === true);
        project.chats.delete(input.id); await chat.close({ forget: input.forget === true, ...(typeof input.archiveAs === 'string' && { archiveAs: input.archiveAs }) });
      }
      return {};
    }
    // Concrete model behind each alias (see resolveModels). Cached for an hour.
    case 'chat/models': {
      const agent = input.agent ?? 'claude';
      if (!['claude', 'codex', 'grok'].includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.');
      if (agent !== 'claude') {
        if (agent === 'grok') {
          const listed = await grokModelsAnswer(project, input);
          if (listed) return listed;
        }
        const result = await agentModelProbe(agent, workspace.root, input.refresh === true).promise;
        const chat = project.chats.get(input.id); if (chat?.agent === agent) chat.loadCatalog(result.catalog, result.models[''], result.configOptions);
        return result;
      }
      const account = project.chats.get(input.id)?.accountId?.() ?? undefined, accountKey = String(account ?? '');
      if (!modelsProbe || modelsProbe.root !== workspace.root || modelsProbe.account !== accountKey || input.refresh === true || Date.now() - modelsProbe.at > 3_600_000) {
        const entry = { at: Date.now(), root: workspace.root, account: accountKey, promise: resolveModels({ env: () => claudeEnvOf(account), tokenOrg: tokenOrgOf(account), cwd: workspace.root, settingsDir: settingsFolder('claude'), init: () => claudeInit(workspace.root, () => claudeEnvOf(account), input.refresh === true) }).catch(() => ({})) };
        modelsProbe = entry;
        entry.promise.then(models => { if (!Object.keys(models).length && modelsProbe === entry) modelsProbe = null; }); // a failed probe is retried next time
      }
      const [probed, catalog] = await Promise.all([modelsProbe.promise, claudeCatalog(input.refresh === true, account)]);
      // An alias the settings don't pin (always the case with an API key in a fresh HOME) is the newest model of its family, so the picker
      // shows "haiku" as that model's row instead of a second, unversioned "Haiku".
      const models = { ...probed };
      for (const alias of ['opus', 'sonnet', 'haiku']) if (!models[alias]) { const row = catalog.find(item => item.main && item.family === alias); if (row) models[alias] = row.id; }
      const chat = project.chats.get(input.id); if (chat?.agent === 'claude') chat.loadCatalog(catalog, models['']);
      return { models, catalog };
    }
    // Just the model list (claudeCatalog: the CLI's own, or the Models API with an API key); cheap or cached, so the "more models" window reads it fresh each time it opens.
    case 'chat/model-catalog': {
      if (input.agent && input.agent !== 'claude') return route('chat/models', input, project);
      const account = project.chats.get(input.id)?.accountId?.() ?? undefined;
      await Promise.race([refreshClaudeCatalog(account), new Promise(resolve => setTimeout(resolve, 8000).unref())]); // a stale list is renewed first, but never held up for long
      return { catalog: await claudeCatalog(false, account) };
    }
    // The agent session ID of a terminal (Claude via its SessionStart hook, Codex via its log); null while unknown.
    case 'terminal/session': return { sessionId: (['claude', 'codex'].includes(input.agent) && await readTerminalSession(project.directory, text(input.id, '터미널 ID', 128), input.agent)) || null };
    case 'terminal/to-chat': return project.chatOpen(() => terminalToChat(project, text(input.id, '터미널 ID', 128), text(input.newId, '채팅 ID', 128), workspace, input.stop === true, input.tryIdle === true));
    // Chat -> terminal, step 1: end the chat's child (refused unless idle) and make its session the restore source; the caller then opens the terminal with `restoreId` and closes the chat.
    case 'chat/to-terminal': {
      const id = text(input.id, '채팅 ID', 128), chat = project.chats.get(id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      const { agent, sessionId, configDir, account } = await chat.handoff({ force: input.force === true });
      await seedTerminalSession(project.directory, id, sessionId, agent);
      return { agent, restoreId: id, cwd: chat.cwd, ...(configDir && { configDir }), ...(account && account !== CLI_ACCOUNT && { account }) };
    }
    case 'chat/commands': {
      const agent = input.agent ?? 'claude';
      if (!['claude', 'codex', 'grok'].includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.');
      const cwd = input.path ? await workspace.resolve(text(input.path, '경로')) : workspace.root;
      const configDir = typeof input.configDir === 'string' && path.isAbsolute(input.configDir) ? input.configDir : '';
      const env = { ...pluginEnv(), ...(configDir ? { [agent === 'codex' ? 'CODEX_HOME' : agent === 'grok' ? 'GROK_HOME' : 'CLAUDE_CONFIG_DIR']: configDir } : {}) };
      const extraNames = Array.isArray(input.names) ? input.names.filter(name => typeof name === 'string') : [];
      // Grok Build publishes its own command list on the running session (available_commands_update); there are no command files of ours to scan.
      if (agent === 'grok') return withPluginCommands(extraNames.map(name => ({ name, description: '' })), pluginSlash);
      // Names come from a running chat's own init event; without them the shared init answer (claudeInit) stands in until a chat has started.
      // The command files (every plugin's SKILL.md and commands) are read once per folder and login; each chat's own name list only picks from them.
      const metaKey = JSON.stringify([agent, cwd, configDir]);
      let scanned = commandMeta.get(metaKey);
      if (!scanned || input.refresh === true || Date.now() - scanned.at > 600_000) {
        scanned = { at: Date.now(), promise: collectCommandMetadata(cwd, os.homedir(), env, agent) };
        commandMeta.set(metaKey, scanned);
        scanned.promise.catch(() => { if (commandMeta.get(metaKey) === scanned) commandMeta.delete(metaKey); });
        if (commandMeta.size > 32) commandMeta.delete(commandMeta.keys().next().value);
      }
      // `quick`: a new Claude chat has no names yet and the CLI's init (claudeInit) takes seconds, up to 25. The command files answer at once so the first `/` already
      // lists the skills; the menu asks again without `quick` for the CLI's own list.
      if (input.quick === true && agent === 'claude' && !extraNames.length) return withPluginCommands(await listCommands(cwd, os.homedir(), { env, names: [], agent, probe: false, metadata: await scanned.promise }), pluginSlash);
      const key = JSON.stringify([agent, cwd, configDir, extraNames]);
      let cached = commandsProbes.get(key);
      if (!cached || input.refresh === true || cached.scanned !== scanned || Date.now() - cached.at > 600_000) {
        cached = { at: Date.now(), scanned, promise: (async () => listCommands(cwd, os.homedir(), { env, names: extraNames.length || agent !== 'claude' ? extraNames : (await claudeInit(cwd, env, input.refresh === true))?.slashCommands, agent, probe: false, metadata: await scanned.promise }))() };
        commandsProbes.set(key, cached);
        cached.promise.catch(() => { if (commandsProbes.get(key) === cached) commandsProbes.delete(key); });
        if (commandsProbes.size > 32) commandsProbes.delete(commandsProbes.keys().next().value);
      }
      return withPluginCommands(await cached.promise, pluginSlash);
    }
    case 'files/upload': {
      // A browser cannot tell the path of a file it was given, so the chat composer sends the bytes and mentions the copy (pruned with the pasted images).
      const bytes = Buffer.from(typeof input.data === 'string' ? input.data : '', 'base64');
      if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw fault('INVALID_INPUT', '파일은 비어 있지 않고 8MB 이하여야 합니다.');
      const name = path.basename(String(input.name ?? '')).replace(/[^\w.\-가-힣]+/g, '_').slice(-80) || 'file';
      return { path: await savePaste(bytes, `upload-${randomUUID()}-${name}`) };
    }
    case 'ide/resolve': case 'ide/open': {
      const chat = project.chats.get(input.chatId);
      const roots = [...new Set([chat?.state().cwd, chat?.cwd, workspace.root].filter(Boolean))];
      const requested = text(input.path ?? '.', '경로', 4096);
      const { root, target } = await resolveIdeTarget(requested, roots);
      if (action === 'ide/resolve') {
        const stat = await fs.stat(target).catch(() => null), open = openChoices(target, stat); // `open`: whether the menu may offer the browser and the default program
        if (!stat) return { path: target, open, missing: true }; // the menu then says so instead of offering editors that cannot open it
        if (input.editor !== true) return { path: target, open }; // no "open in ADE" for a file that is not there (a dead tab saying it was deleted)
        const relative = path.relative(workspace.root, target);
        if (!relative) return { path: target, open };
        const inProject = relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
        // `external`: the window's own editor tab for a file outside the project (editorFile reads and saves it); a plugin or remote device never gets it.
        return { path: target, open, base: workspace.root, editor: inProject
          ? { file: relative.split(path.sep).join('/') }
          : { folder: await fs.realpath(path.dirname(target)).catch(() => path.dirname(target)), file: path.basename(target), ...(plugin === null && { external: target }) } };
      }
      const whole = value => (Number.isSafeInteger(value) && value > 0 ? value : undefined);
      return openPath({ ide: text(input.ide, '편집기', 100), root, target, line: whole(input.line), column: whole(input.column) });
    }
    case 'files/directory': return { entries: await projectDirectory(workspace, input.path) };
    case 'files/git-status': {
      // The tree's git colours. Same reuse rule as git/status: while the files and git's own folder are unchanged, the last answer stands (at most 30 s).
      const { key } = await gitReadKey(project, workspace.root, Boolean(repo?.worktreeEnabled));
      const last = project.treeStates?.get(workspace.root);
      if (key && last?.key === key && Date.now() - last.at < 30_000) return last.result;
      const result = { states: await readTreeStates(runtime) };
      if (key) (project.treeStates ??= new Map()).set(workspace.root, { key, at: Date.now(), result });
      return result;
    }
    case 'files/read': {
      const [space, name] = editorFile(workspace, input.path, plugin);
      const file = await readProjectFile(space, name);
      // The editor polls with the revision it holds: nothing to send back when the text is the same (especially large files over a slow link).
      return { file: file && typeof input.revision === 'string' && file.revision === input.revision ? { revision: file.revision, unchanged: true } : file };
    }
    case 'files/write': { const [space, name] = editorFile(workspace, input.path, plugin); return writeProjectFile(space, { ...input, path: name }); }
    case 'files/create': await createProjectEntry(workspace, input); return {};
    case 'files/move': await moveProjectEntries(workspace, input); return {};
    case 'files/copy': return copyProjectEntries(workspace, input);
    case 'files/delete': await deleteProjectEntries(workspace, input); return {};
    case 'files/list': {
      // For @-mentions in the chat composer: tracked plus untracked-but-not-ignored files, with their folders.
      const cwd = input.path ? await workspace.resolve(text(input.path, '경로')) : workspace.root;
      const result = await runtime.processes.exec('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd, timeoutMs: 10_000, maxOutputBytes: 32 * 1024 * 1024 }).catch(() => null);
      if (!result || result.exitCode !== 0) {
        // Not a git folder: walk it breadth-first (3 levels, 20k entries), skipping dependency/VCS folders.
        const found = [], skip = new Set(['.git', 'node_modules']);
        for (let level = [''], depth = 0; level.length && depth < 4 && found.length < 20_000; depth++) {
          const next = [];
          for (const dir of level) for (const entry of await fs.readdir(path.join(cwd, dir), { withFileTypes: true }).catch(() => [])) {
            if (skip.has(entry.name)) continue;
            if (entry.isDirectory()) { found.push(`${dir}${entry.name}/`); next.push(`${dir}${entry.name}/`); } else found.push(`${dir}${entry.name}`);
          }
          level = next;
        }
        return { files: found };
      }
      const files = result.stdout.split('\0').filter(Boolean).slice(0, 50_000), dirs = new Set();
      for (const file of files) for (let at = file.indexOf('/'); at > 0; at = file.indexOf('/', at + 1)) dirs.add(file.slice(0, at + 1));
      return { files: [...dirs, ...files] };
    }
    case 'terminal/follow-up': {
      const prompt = text(input.prompt, '후속 입력', 16000), requestId = text(input.requestId, '요청 ID', 100);
      if (!prompt.trim() || /[\x00-\x08\x0b-\x1f\x7f]/.test(prompt) || !Number.isSafeInteger(input.sequence)) throw fault('INVALID_INPUT', '후속 입력을 확인하세요.');
      const terminal = project.terminals.get(input.id);
      if (!terminal || terminal.exited || !terminal.native.pid) return { accepted: false };
      if (terminal.lastFollowUp === requestId) return { accepted: true };
      const table = await processTable([terminal.native.pid]);
      const agentProcess = table && terminalProcesses(table)(terminal.native.pid);
      if (terminal.lastFollowUp === requestId) return { accepted: true };
      // Recheck after ps: a CLI may have exited or redrawn its composer since the window observed completion.
      if (!agentProcess || agentProcess.agent !== 'claude' || agentProcess.ssh || terminal.exited || project.terminals.get(input.id) !== terminal || terminal.sequence !== input.sequence) return { accepted: false };
      terminal.native.write(`\x1b[200~${prompt}\x1b[201~\r`); terminal.commandAt = Date.now();
      terminal.lastFollowUp = requestId;
      return { accepted: true };
    }
    default: throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
  }
}

function trusted(request, requireOrigin = true) {
  return request.headers.host === new URL(origin).host && (!requireOrigin || request.headers.origin === origin);
}
function authenticated(request) {
  const match = /(?:^|;\s*)ade_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie || '');
  return match && sessions.has(match[1]);
}

// The files named on the ADE_ARTIFACT lines of these answers of a chat (scheduler/artifacts.js), read from the folder the chat works in.
async function chatArtifactsOf(input) {
  const chat = projects.get(input.projectId)?.chats.get(String(input.chat));
  if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
  const ids = Array.isArray(input.messages) ? input.messages.filter(item => typeof item === 'string').slice(0, 200) : [];
  return chatArtifacts(chat.messages(ids), { home: os.homedir(), cwd: chat.state().cwd || chat.cwd });
}

// The path inside a chat's own capture folder (ADE_MEDIA_DIR), or null. That folder is read as a workspace of its own, so the same refusals apply: no ..,
// no links, pictures and videos only.
function captureOf(mediaDir, wanted) {
  const inside = mediaDir && path.isAbsolute(wanted) && path.relative(mediaDir, wanted);
  return inside && inside !== '..' && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside) ? inside : null;
}
// A chat that is not open now (its tab was closed, or MoonerADE has just started) still has the captures it made: the V2 screen keeps showing its
// reports. Only that folder is read; a file of the folder it worked in needs the chat itself.
async function openClosedChatMedia(directory, chatId, wanted) {
  const mediaDir = path.join(chatFolder(directory, chatId), 'media'), capture = captureOf(mediaDir, wanted);
  if (!capture || !await fs.stat(mediaDir).then(stat => stat.isDirectory(), () => false)) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
  return openProjectMedia(new LocalWorkspace(mediaDir), capture);
}
// The picture or video a chat names, opened for reading. The HTTP route and the remote `chat/media` action share it, so both refuse the same things.
async function openChatMedia(chat, wanted) {
  const capture = captureOf(chat.mediaDir, wanted);
  if (capture) return openProjectMedia(new LocalWorkspace(chat.mediaDir), capture);
  const workspace = new LocalWorkspace(chat.cwd);
  // Claude can enter a nested worktree mid-chat. Its reported path must still be inside the original workspace.
  const active = chat.state().cwd;
  const directory = active && active !== chat.cwd ? await workspace.resolve(active).catch(() => chat.cwd) : chat.cwd;
  return openProjectMedia(workspace, wanted, directory);
}
async function serveChatMedia(request, response, params) {
  if (!authenticated(request)) throw fault('UNAUTHORIZED', '로컬 인증이 필요합니다.', 401);
  const projectId = params.get('projectId'), chatId = params.get('chatId'), chat = projects.get(projectId)?.chats.get(chatId);
  // The project itself may not be open yet either, so its folder comes from the id (a SHA-256, see openProject).
  if (!chat && !/^[a-f0-9]{64}$/.test(projectId ?? '')) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
  const wanted = text(params.get('path'), '미디어 경로');
  await sendMedia(request, response, await (chat ? openChatMedia(chat, wanted) : openClosedChatMedia(path.join(dataRoot, projectId), chatId, wanted)));
}

// The editor's image viewer: a project file by its path from the project folder (the chat route above resolves against a chat's folder).
async function serveProjectMedia(request, response, params) {
  if (!authenticated(request)) throw fault('UNAUTHORIZED', '로컬 인증이 필요합니다.', 401);
  const project = projects.get(params.get('projectId'));
  if (!project) throw fault('NOT_FOUND', '프로젝트를 찾을 수 없습니다.', 404);
  // The window's media tab may hold a picture or video from outside the project (an "ADE에서 열기" file, see editorFile); a remote device reaches media through remote-media.js instead.
  const [space, name] = editorFile(project.runtime.workspace, text(params.get('path'), '미디어 경로'), null);
  await sendMedia(request, response, await openProjectMedia(space, name));
}

async function sendMedia(request, response, { handle, size, type }) {
  try {
    response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Accept-Ranges', 'bytes');
    const range = request.method === 'GET' && request.headers.range;
    let start = 0, end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      } else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
      if ((!match?.[1] && !match?.[2]) || start > end) {
        response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
        return;
      }
      response.statusCode = 206;
      response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    response.setHeader('Content-Type', type);
    response.setHeader('Content-Length', end - start + 1);
    if (request.method === 'HEAD' || !size) response.end();
    else await pipeline(handle.createReadStream({ start, end, autoClose: false }), response);
  } finally { await handle.close(); }
}

// Most API calls use the small JSON limit; authenticated editor saves can hold much larger documents.
async function body(request, limit = 3 * 1024 * 1024) {
  if (request.headers['content-type'] !== 'application/json') throw fault('INVALID_CONTENT_TYPE', 'JSON 요청만 허용됩니다.', 415);
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > limit) throw fault('PAYLOAD_TOO_LARGE', '요청이 너무 큽니다.', 413); chunks.push(chunk); }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fault('INVALID_JSON', '잘못된 JSON입니다.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fault('INVALID_INPUT', '객체 요청이 필요합니다.');
  return value;
}
const server = http.createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', devWeb ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' data: blob: https:; media-src 'self' https: blob:; worker-src 'self' blob:; frame-src 'self' http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' data: https:; media-src 'self' https: blob:; frame-src 'self' http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    if (closing) throw fault('SHUTTING_DOWN', '서버가 종료 중입니다.', 503);
    if (!trusted(request, false)) throw fault('UNTRUSTED_HOST', '잘못된 Host입니다.', 403);
    const url = new URL(request.url, origin);
    if ((url.pathname === '/chat-media' || url.pathname === '/project-media') && (request.method === 'GET' || request.method === 'HEAD')) {
      await (url.pathname === '/chat-media' ? serveChatMedia : serveProjectMedia)(request, response, url.searchParams);
    } else if (url.pathname === '/orch-media' && (request.method === 'GET' || request.method === 'HEAD')) {
      // A picture or video a report holds (orchestration/reports.js): only what a block of that report names.
      if (!authenticated(request)) throw fault('UNAUTHORIZED', '로컬 인증이 필요합니다.', 401);
      const named = key => text(url.searchParams.get(key), '보고서 파일', 64);
      await sendMedia(request, response, await orchReports.media(named('orch'), named('report'), named('asset')));
    } else if (url.pathname === '/orch-app-frame.html' && request.method === 'GET') {
      // The one page that frames a running app of this computer for a report (orchestration/app-frame.js): its policy allows that app and nothing else.
      if (!authenticated(request)) throw fault('UNAUTHORIZED', '로컬 인증이 필요합니다.', 401);
      const app = appUrl(url.searchParams.get('url'), adePorts());
      response.setHeader('Content-Security-Policy', appFrameCsp(app)); response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.setHeader('Cache-Control', 'no-store');
      response.end(appFrameHtml(app));
    } else if (url.pathname.startsWith('/api/')) {
      if (request.method !== 'POST' || !trusted(request)) throw fault('UNTRUSTED_ORIGIN', '동일 출처 POST만 허용됩니다.', 403);
      const wideBody = url.pathname.startsWith('/api/feedback/image/') || url.pathname === '/api/files/upload' || (verifyPlugins && url.pathname === '/api/verify/plugins/uploadZip');
      const fileWrite = url.pathname === '/api/files/write';
      if (fileWrite && !authenticated(request)) throw fault('UNAUTHORIZED', '로컬 인증이 필요합니다.', 401);
      const input = await body(request, url.pathname === '/api/chat/send' || url.pathname === '/api/desk/send' || url.pathname === '/api/sched/decide' ? MAX_CHAT_SEND_BODY :
        fileWrite ? bufferLimits.MAX_STRING_LENGTH : wideBody ? 12 * 1024 * 1024 : undefined);
      let value;
      if (url.pathname === '/api/auth') {
        if (!authenticated(request)) {
          if (!bootstrapMatches(input.token)) throw fault('UNAUTHORIZED', '앱을 다시 시작하세요.', 401);
          const token = devSession || randomBytes(32).toString('hex'); sessions.add(token);
          response.setHeader('Set-Cookie', `ade_session=${token}; HttpOnly; SameSite=Strict; Path=/`);
        }
        value = verifyPlugins ? { verifyPlugins: true } : {};
      } else if (url.pathname === '/api/client/error') {
        // A render crash can happen before sign-in. Same-origin (checked above) is what keeps the report on this app; the body is clipped and a repeat is dropped.
        value = await recordClientError(input);
      } else {
        if (!authenticated(request)) throw fault('UNAUTHORIZED', '로컬 인증이 필요합니다.', 401);
        perfCounters?.api(url.pathname.slice(5));
        value = await route(url.pathname.slice(5), input, projects.get(input.projectId));
      }
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(value));
    } else {
      if (request.method !== 'GET') throw fault('NOT_FOUND', '경로가 없습니다.', 404);
      // Interactive chat UIs run in an iframe on this page; it has its own, much tighter CSP and needs no session.
      // A plugin's orchestration screen (API v5) runs in a frame of its own, as closed as the one above (orch-stage-frame.js).
      if (url.pathname === '/plugin-page-frame.html') { response.setHeader('Content-Security-Policy', PAGE_FRAME_CSP.replace('font-src data:', `font-src data: http://${request.headers.host}`)); response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(PAGE_FRAME_HTML); return; }
      if (url.pathname === '/orch-stage-frame.html') { response.setHeader('Content-Security-Policy', STAGE_FRAME_CSP.replace('font-src data:', `font-src data: http://${request.headers.host}`)); response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(STAGE_FRAME_HTML); return; }
      if (url.pathname === '/ade-ui-frame.html') { response.setHeader('Content-Security-Policy', UI_FRAME_CSP.replace('font-src data:', `font-src data: http://${request.headers.host}`)); response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(UI_FRAME_HTML); return; }
      // Feedback screenshots for the inbox: same session cookie as the API, names checked by the store.
      if (url.pathname.startsWith('/feedback-file/')) {
        if (!authenticated(request)) throw fault('UNAUTHORIZED', '로컬 인증이 필요합니다.', 401);
        const [, , id, name] = url.pathname.split('/');
        const file = feedback.filePath(decodeURIComponent(id ?? ''), decodeURIComponent(name ?? ''));
        const content = await fs.readFile(file);
        response.setHeader('Content-Type', file.endsWith('.png') ? 'image/png' : 'image/jpeg');
        response.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        response.end(content);
        return;
      }
      // The app's font files are public; an interactive UI frame (opaque origin) loads them too, which needs CORS.
      if (/\.(woff2?|ttf)$/.test(url.pathname)) response.setHeader('Access-Control-Allow-Origin', '*');
      if (vite) {
        await new Promise((resolve, reject) => { response.once('close', resolve); vite.middlewares(request, response, error => reject(error || fault('NOT_FOUND', '경로가 없습니다.', 404))); });
        return;
      }
      const pathname = decodeURIComponent(url.pathname);
      const file = path.resolve(webRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!file.startsWith(webRoot + path.sep)) throw fault('INVALID_PATH', '잘못된 경로입니다.', 403);
      const content = await fs.readFile(file);
      response.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.png': 'image/png', '.map': 'application/json' })[path.extname(file)] || 'application/octet-stream');
      response.end(content);
    }
  } catch (error) {
    if (response.headersSent || response.destroyed) { response.destroy(); return; }
    response.statusCode = error.status || (error.code === 'ENOENT' ? 404 : 400);
    response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ error: errorValue(error) }));
  }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
server.on('upgrade', (request, socket, head) => {
  // With ADE_DEV=1 Vite's own listener (hmr.server is this server) answers its HMR sockets (/?token=…, protocol vite-hmr / vite-ping), so this handler must
  // not close them: they get the same same-origin + signed-in check as /ws and are then left to Vite. Without it every edit needed a manual reload.
  const hmr = devWeb && /^vite-(hmr|ping)$/.test(request.headers['sec-websocket-protocol'] ?? '');
  if ((request.url !== '/ws' && !hmr) || !trusted(request) || !authenticated(request)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
  if (hmr) return;
  wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws));
});
// Pasted images are files the agent CLI reads by path. They live in the app's own folder (not the shared temp folder, where
// any local user could read them), are removed after a day, and the folder is kept under a size cap, oldest first.
const pasteDir = path.join(dataRoot, 'paste');
const PASTE_TTL_MS = 24 * 60 * 60_000, PASTE_TOTAL_BYTES = 256 * 1024 * 1024;
// What savePaste wrote: pasted images (`paste-<uuid>.<ext>`) and files sent by a window that cannot name a local path (`upload-<uuid>-<name>`).
const PASTE_NAME = /^(?:paste-[\w-]+\.\w+|upload-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-.+)$/;
async function prunePastes(incoming = 0) {
  const entries = await fs.readdir(pasteDir, { withFileTypes: true }).catch(() => []);
  const files = (await Promise.all(entries.filter(entry => entry.isFile() && PASTE_NAME.test(entry.name)).map(async entry => {
    const file = path.join(pasteDir, entry.name);
    return fs.stat(file).then(stat => ({ file, size: stat.size, mtimeMs: stat.mtimeMs }), () => null);
  }))).filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
  let total = files.reduce((sum, item) => sum + item.size, 0) + incoming;
  for (const item of files) {
    if (Date.now() - item.mtimeMs < PASTE_TTL_MS && total <= PASTE_TOTAL_BYTES) continue;
    await fs.rm(item.file, { force: true }).catch(() => {}); total -= item.size;
  }
}
const pasteTimer = setInterval(() => void prunePastes(), 60 * 60_000);
pasteTimer.unref();
void prunePastes();
async function savePaste(bytes, name) {
  await fs.mkdir(pasteDir, { recursive: true, mode: 0o700 });
  await prunePastes(bytes.length);
  const file = path.join(pasteDir, name);
  await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  return file;
}
// A client that went away no longer owns any terminal's size; whoever types or resizes next takes it.
function releaseSizes(client) { for (const project of projects.values()) for (const terminal of project.terminals.values()) terminal.sizing.release(client); }
// One message from a client: the window's /ws socket, or a plugin's workspace session.
async function handleClientMessage(socket, message) {
  let projectId;
  try {
    if (!message || typeof message !== 'object') throw fault('INVALID_INPUT', '잘못된 메시지입니다.');
    projectId = message.projectId;
    const project = projects.get(message.projectId);
    if (!project) throw fault('NOT_FOUND', '프로젝트가 없습니다.', 404);
    if (message.type === 'subscribe') {
      // Subscriptions are additive: one socket streams every open project.
      if (socket.projects.size >= 64) throw fault('INVALID_INPUT', '구독할 수 있는 프로젝트 수를 초과했습니다.');
      // Unsent output is already in the replay; flushing it first keeps it from arriving twice.
      for (const terminal of project.terminals.values()) terminal.flush();
      socket.projects.add(project.id);
      const tagged = value => send(socket, { ...value, projectId: project.id });
      tagged({ type: 'snapshot', snapshot: snapshot(project) });
      // The size comes before the replay, so a client draws the replayed screen at the size it was written for.
      // `since` ({[id]: {stream, offset}}) names the output a client already holds (a phone coming back to a project): it
      // gets only what came after, as an `append` replay, instead of the whole buffer again.
      const since = message.since && typeof message.since === 'object' && !Array.isArray(message.since) ? message.since : {};
      for (const [id, terminal] of project.terminals) {
        if (terminal.sizing.size) tagged({ type: 'terminal/size', id, ...terminal.sizing.size });
        const held = Object.hasOwn(since, id) && since[id]?.stream === terminal.stream ? terminal.buffer.since(since[id].offset) : null;
        tagged({ type: 'terminal/replay', id, data: held ?? terminal.buffer.text, ...(held !== null && { append: true }), stream: terminal.stream, offset: terminal.buffer.written,
          sequence: terminal.sequence, exited: terminal.exited, status: terminal.status.status });
      }
      for (const [id, terminal] of project.terminals) if (terminal.ssh) tagged({ type: 'terminal/ssh', id, ssh: true });
      for (const [id, terminal] of project.terminals) if ('agent' in terminal) tagged({ type: 'terminal/agent', id, agent: terminal.agent, ssh: terminal.ssh });
      for (const [id, terminal] of project.terminals) if (terminal.cache?.value) tagged({ type: 'terminal/cache', id, cache: terminal.cache.value });
    } else if (message.type === 'terminal/watch') {
      // A device that saves data shows this terminal (or stopped): its output flows (from `since`, the output it holds) or stops (lazy-output.js).
      const terminal = project.terminals.get(message.id);
      if (!socket.lazy || !socket.projects.has(project.id) || !terminal) return;
      socket.lazy.watchTerminal(message.id, message.on === true);
      if (message.on !== true) return;
      terminal.flush();
      const since = message.since && typeof message.since === 'object' && message.since.stream === terminal.stream ? terminal.buffer.since(message.since.offset) : null;
      send(socket, { type: 'terminal/replay', projectId: project.id, id: message.id, data: since ?? terminal.buffer.text, ...(since !== null && { append: true }), stream: terminal.stream, offset: terminal.buffer.written,
        sequence: terminal.sequence, exited: terminal.exited, status: terminal.status.status });
    } else if (message.type === 'unsubscribe') {
      socket.projects.delete(project.id);
      for (const terminal of project.terminals.values()) terminal.sizing.release(socket);
    } else if (socket.projects.has(project.id)) {
      const terminal = project.terminals.get(message.id);
      // Input and resize events can still arrive while the client removes an exited pane.
      if (!terminal || terminal.exited) return;
      if (message.type === 'terminal/input') {
        if (typeof message.data !== 'string' || message.data.length > 16384) throw fault('INVALID_INPUT', '잘못된 터미널 입력입니다.');
        if (typedInput(message.data)) { terminal.sizing.input(socket); terminal.inputAt = Date.now(); }
        // Enter, Ctrl+C or Ctrl+D is how a command (an agent, ssh) starts or ends: the process poller looks again on the next tick.
        if (/[\r\x03\x04]/.test(message.data)) terminal.commandAt = Date.now();
        terminal.native.write(message.data);
      } else if (message.type === 'terminal/paste-image') {
        // Agent CLIs take an image by file path; write the pasted clipboard image to a file and type its path.
        const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[message.mime];
        if (!ext || typeof message.data !== 'string') throw fault('INVALID_INPUT', '지원하지 않는 이미지입니다.');
        const bytes = Buffer.from(message.data, 'base64');
        if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw fault('INVALID_INPUT', '이미지 크기가 올바르지 않습니다.');
        terminal.sizing.input(socket); terminal.inputAt = Date.now();
        const name = `paste-${randomUUID()}.${ext}`;
        // Over ssh the CLI runs on the remote host, which cannot read a local path; the image goes there through the same ssh setup.
        if (terminal.ssh && terminal.sshCommand) {
          const remote = await uploadOverSsh(terminal.sshCommand, bytes, name).catch(error => {
            throw fault('INVALID_INPUT', `원격 서버로 이미지를 보내지 못했습니다 (키 인증 또는 ControlMaster 연결이 필요합니다): ${error.message}`);
          });
          const quoted = remote.windows ? (/\s/.test(remote.path) ? `"${remote.path}"` : remote.path)
            : /[^\w@%+=:,./-]/.test(remote.path) ? `'${remote.path.replaceAll("'", `'\\''`)}'` : remote.path;
          if (!terminal.exited) terminal.native.write(`${quoted} `);
          return;
        }
        const file = await savePaste(bytes, name);
        if (!terminal.exited) terminal.native.write(/\s/.test(file) ? (process.platform === 'win32' ? `"${file}" ` : `'${file.replaceAll("'", `'\\''`)}' `) : `${file} `);
      } else if (message.type === 'terminal/resize') {
        // The size this client would like; terminal-size.js decides whether the PTY takes it now.
        const size = validSize(message);
        if (!size) throw fault('INVALID_INPUT', '잘못된 터미널 크기입니다.');
        terminal.sizing.want(socket, size.cols, size.rows, message.claim === true);
      }
      else throw fault('INVALID_INPUT', '잘못된 메시지입니다.');
    }
  } catch (error) { send(socket, { type: 'error', error: errorValue(error), ...(typeof projectId === 'string' && { projectId }) }); }
}
wss.on('connection', socket => {
  socket.projects = new Set();
  clients.add(socket);
  socket.on('close', () => { clients.delete(socket); releaseSizes(socket); });
  socket.on('message', raw => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return send(socket, { type: 'error', error: errorValue(fault('INVALID_JSON', '잘못된 JSON입니다.')) }); }
    void handleClientMessage(socket, message);
  });
});
// Workspace sessions of plugins that declared the `workspace` permission (docs/PLUGINS.md). The app relays them over IPC; a
// session joins `clients` like a window does, so it gets the same broadcasts, and its requests go through the same handlers.
const PLUGIN_BUFFER = 8 * 1024 * 1024;
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{1,39}$/, SESSION_ID = /^[\w-]{1,64}$/;
const pluginSessions = new Map(); // `${plugin}\0${generation}\0${session}` -> client
const toApp = (value, done) => { if (verifyPlugins) { verifyPlugins.fromServer(value); done?.(); } else if (process.connected) process.send(value, done); else done?.(); };
const pluginTerminals = plugin => [...projects.values()].reduce((sum, project) => sum + [...project.terminals.values()].filter(terminal => terminal.openedBy === plugin && !terminal.exited).length, 0);
// `quiet`: a session the plugin keeps for itself (no person waits on it, e.g. watching agents to notify a phone); it does not
// count as work in progress for the update restart (busyReport).
// `who`: what the rest of the server sees as the one that asks (device-role.js).
function openPluginSession(address, key, workspaceContract, { quiet = false, lazyOutput = false, who = address.plugin } = {}) {
  const { plugin, apiVersion, generation } = address;
  let pending = 0, closed = false;
  const client = {
    plugin, who, apiVersion, generation, workspaceContract, quiet, lazy: null, sessionId: address.session,
    projects: new Set(),
    get readyState() { return closed ? 3 : 1; },
    // Bytes handed to the IPC channel and not yet written; a session that stops reading is closed, as a slow window is.
    get bufferedAmount() { return pending; },
    send(text) {
      if (closed) return;
      pending += text.length;
      toApp({ ...address, op: 'message', text }, () => { pending -= text.length; });
    },
    close() {
      if (closed) return;
      closed = true;
      clients.delete(client); pluginSessions.delete(key); releaseSizes(client);
      toApp({ ...address, op: 'closed' });
    }
  };
  if (lazyOutput) client.lazy = createLazyOutput({ out: value => deliver(client, value), terminalInfo: (projectId, id) => terminalInfo(projects.get(projectId)?.terminals.get(id)) });
  pluginSessions.set(key, client); clients.add(client);
}
// What a device that does not watch a terminal still sees of it: its title and whether its agent asks something (terminal-question.js).
function terminalInfo(terminal) {
  if (!terminal) return {};
  // A 7501 report (a status without `source`) says outright whether the CLI asks; only without one is the output read, as the page does (Panes.tsx).
  const status = terminal.status.status, agent = status?.agent ?? terminal.agent;
  if (status && !status.source) return { title: terminal.title, asking: status.state === 'blocked' };
  return { title: terminal.title, asking: Boolean(agent) && terminalAsks(terminal.buffer.text.slice(-4096), terminal.title ?? '') };
}
// A git worktree of one of the project's repositories may host a chat although it lies outside the project folder (a plugin's work folder).
async function projectWorktree(project, requested) {
  const real = path.isAbsolute(String(requested)) ? await fs.realpath(requested).catch(() => null) : null;
  if (!real) return null;
  for (const repo of project.repositories) {
    const listed = await new Promise(resolve => execFile('git', ['-C', repo.path, 'worktree', 'list', '--porcelain'], { windowsHide: true, timeout: 10_000 }, (error, stdout) => resolve(error ? '' : stdout)));
    for (const line of listed.split('\n')) if (line.startsWith('worktree ') && await fs.realpath(line.slice(9)).catch(() => null) === real) return real;
  }
  return null;
}
async function pluginApi(client, action, input, { confirmed = false } = {}) {
  const { who: plugin, workspaceContract } = client;
  if (typeof action !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) throw fault('INVALID_INPUT', '잘못된 요청입니다.');
  // The built-in agent bus also reaches the chat worktree routes (app-internal, see chat-worktree-routes.js); answered in full, not in the contract's shape.
  const internal = builtinWorkspaceRequest(plugin, action, input);
  const request = internal ?? workspaceContract.request(action, input);
  // The action and the version are named so the person and the agent can tell which side has to be updated (feedback #71).
  if (!request) throw fault('NOT_FOUND', `이 플러그인 API 버전(v${client.apiVersion ?? 1})에서는 지원하지 않는 작업입니다: ${action.slice(0, 60)}`, 404);
  // The scheduler is the remote plugin's on any version (its own allow-list decides what a device may do), another plugin's from API v4 on.
  if (action.startsWith('sched/') && plugin !== DEVICE && !(client.apiVersion >= 4) && !internal) throw fault('NOT_FOUND', `이 플러그인 API 버전(v${client.apiVersion ?? 1})에서는 지원하지 않는 작업입니다: ${action.slice(0, 60)}. 스케줄러는 v4부터 써요.`, 404);
  // The pages and panels of plugins are the app's own screens: a person's device asks for them, never another plugin (a page may act as its plugin).
  if (/^plugins\/(page|panel)/.test(action) && plugin !== DEVICE) throw fault('FORBIDDEN', '연결된 기기에서만 쓸 수 있는 요청입니다.', 403);
  // The remote plugin opens what a person asks for on a phone or another PC: it has the PC's own limits (per project, in all), not a plugin's.
  const max = workspaceContract.limits.terminals;
  if (action === 'terminal/open' && plugin !== DEVICE && pluginTerminals(plugin) >= max) throw fault('TERMINAL_LIMIT', `플러그인은 터미널을 최대 ${max}개까지 열 수 있습니다.`);
  // A remote device that opened a `!` card asks for its live output (and stops asking when it closes the card): what the run has printed so far comes back, the rest as events.
  // The page turns data saving on or off for its session (always before it subscribes; lazy-output.js).
  if (action === 'session/lazy') {
    if (!client.lazy) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    client.lazy.enable(request.on === true);
    return workspaceContract.result(action, { on: client.lazy.enabled });
  }
  // A chat pane went out of sight: only its status goes on reaching this device, until `chat/open` again.
  if (action === 'chat/unwatch') {
    if (!client.lazy) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    client.lazy.unwatch(text(request.id, '채팅 ID', 128));
    return workspaceContract.result(action, {});
  }
  if (action === 'chat/shell-watch') {
    if (!client.lazy) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    const run = text(request.runId, '실행 ID', 256);
    client.lazy.watch(run, request.on === true);
    return workspaceContract.result(action, request.on === true ? projects.get(request.projectId)?.chats.get(request.id)?.shellSoFar(run) ?? {} : {});
  }
  // A feedback proposal (API v3) arrives here only after the person said 제출 in MoonerADE's dialog: the desktop marks it `confirmed`
  // outside the plugin's input (plugin-core.js relayWorkspace). It becomes the person's own feedback and goes to the send queue.
  if (action === 'feedback/propose') {
    if (!confirmed) throw fault('FORBIDDEN', '사용자가 확인한 피드백만 제출할 수 있습니다.', 403);
    const item = await feedback.create({ title: request.title, body: request.body, types: request.types });
    try { return workspaceContract.result(action, await feedbackSubmit(item.id)); }
    catch (error) { throw Object.assign(error, { message: `${error.message} 초안은 피드백 요청에 남아 있습니다.` }); }
  }
  // API v6: what the plugin declared decides. A plugin that declared only `scheduler` has sessions for the scheduler alone.
  if (client.apiVersion >= 6 && plugin !== DEVICE && !internal) {
    const grants = pluginGrants.get(plugin);
    if (action.startsWith('sched/')) return workspaceContract.result(action, await schedRoute(action, request, plugin, { grants: grants ?? {}, confirmed }));
    if (!grants?.workspace) throw fault('FORBIDDEN', '플러그인이 plugin.json에 workspace를 선언하지 않았습니다.', 403);
  }
  // A plugin's screen on a device: what its plugin asks to confirm next goes to that device (plugin-core.js pageMessage).
  const value = await route(action, action === 'plugins/page-post' ? { ...request, device: client.sessionId } : request, projects.get(request.projectId), plugin);
  if (client.lazy?.enabled) {
    if ((action === 'chat/open' || action === 'chat/history') && Array.isArray(value?.events)) value.events = client.lazy.events(value.events);
    if (action === 'chat/open' && value?.id) client.lazy.opened(value.id, value.state);
    if (action === 'chat/blocks' && Array.isArray(value?.events)) value.events = value.events.map(filledMessage);
    if ((action === 'project/open' || action === 'snapshot') && Array.isArray(value?.chats)) value.chats = value.chats.map(item => ({ ...item, state: client.lazy.statusOnly(item.state) }));
  }
  if (action === 'terminal/open' && value?.id) {
    const terminal = projects.get(input.projectId)?.terminals.get(value.id);
    if (terminal) terminal.openedBy = plugin;
  }
  // The bus tag and role reach built-in plugins only (never the window's or another plugin's answer): the tag is what makes a bus header ADE's own.
  // An orchestrator's entry also says what it may hand out (the bus writes that into the header of what it sends, bus.mjs): to its own runners
  // always, to ordinary chats only when the user turned that on for it; and what may be done with finished work under the user's settings.
  if (internal) {
    if (action !== 'chat/peers' || !Array.isArray(value)) return value;
    return Promise.all(value.map(async peer => {
      const chat = projects.get(peer.projectId)?.chats.get(peer.id), role = chat?.role?.() ?? '', orch = chat?.orch?.() ?? '';
      const own = role === 'orchestrator' ? await orchStore.config(orch).catch(() => null) : null;
      // A Claude chat's prompt cache clock (its cache timer): the bus holds a message that would wake a chat whose cache ran out until the user says yes (bus.mjs coldMinutes).
      const cache = chat?.agent === 'claude' ? chat.state().cache : null;
      return { ...peer, worktree: peerWorktree(chat), busTag: chat?.busTag?.() ?? '', role, orch, ...(own && { delegates: own.adeChats === 'delegate', finish: finishLine(effective(orchSettings, own).commit), standing: orchRules.standing() }),
        ...(Number.isFinite(cache?.at) && Number.isFinite(cache?.ttl) && { cache: { at: cache.at, ttl: cache.ttl } }) };
    }));
  }
  // After the contract's filter (what a plugin may see), and only for the replies worth it on a phone's slow link (web/src/transport.ts asks).
  const result = workspaceContract.result(action, value);
  if (action === 'app/state' && plugin === DEVICE && value?.settings && result) result.settings = { ...result.settings, ...ownerSettings(value.settings) };
  // Answers that rarely change: a device that holds one gets `unchanged` instead of it again (remote-ui.js cachedReply).
  if (CACHED_ACTIONS.has(action) && typeof request.cache === 'string') return cachedReply(result, request);
  return GZIP_ACTIONS.has(action) ? gzipReply(result, request) : result;
}
// A plugin page's scheduler request (API v6 `ade.sched`, through the window that shows the page, plugin-page-frame.js): the v6 contract shapes it and
// the plugin's grants decide, as for its process. `confirmed`: the window showed MoonerADE's own dialog for a draft run (web/src/PluginFrame.tsx);
// the page's frame has no network and cannot reach this route itself.
async function pageApi(input) {
  const id = String(input.id ?? ''), action = String(input.action ?? '');
  if (!pluginScreen(id, input.panel)) throw fault('PLUGIN_UI_UNAVAILABLE', '이 화면을 쓸 수 있는 플러그인이 없습니다.', 404);
  const contract = pluginRegistry.get(pluginGrants.get(id)?.apiVersion ?? 6)?.workspace;
  const request = contract && action.startsWith('sched/') ? contract.request(action, input.input ?? {}) : null;
  if (!request) throw fault('NOT_FOUND', '플러그인 페이지에서 쓸 수 없는 요청입니다.', 404);
  return contract.result(action, await schedRoute(action, request, id, { grants: pluginGrants.get(id) ?? {}, confirmed: input.confirmed === true }));
}
const GZIP_ACTIONS = new Set(['chat/open', 'chat/history', 'chat/blocks', 'chat/tool-output', 'chat/sessions', 'files/list', 'files/read', 'git/log', 'chat/turn-file']);

function pluginWorkspace(message) {
  const { plugin, op, session, apiVersion, generation } = message;
  const contract = pluginRegistry.get(apiVersion)?.workspace;
  if (!contract || !PLUGIN_ID.test(plugin ?? '') || !SESSION_ID.test(generation ?? '')) return;
  if (op === 'close-all') {
    for (const client of [...pluginSessions.values()]) if (client.plugin === plugin && client.generation === generation) client.close();
    return;
  }
  if (!SESSION_ID.test(session ?? '')) return;
  const address = { type: 'plugin/workspace', plugin, apiVersion, generation, session };
  const key = `${plugin}\0${generation}\0${session}`;
  const client = pluginSessions.get(key);
  if (client && client.apiVersion !== apiVersion) return;
  if (op === 'open') {
    if (client) return;
    const sessions = [...pluginSessions.values()].filter(item => item.plugin === plugin).length;
    if (sessions >= contract.limits.sessions) return toApp({ ...address, op: 'closed' });
    // What a device is sent does not follow the API version of the plugin that carries it: the phones and PCs out there read the first one's shapes.
    const device = message.device === true;
    openPluginSession(address, key, device ? pluginRegistry.get(1).workspace : contract, { quiet: message.quiet === true, lazyOutput: message.lazyOutput === true, ...(device && { who: DEVICE }) });
  } else if (op === 'close') client?.close();
  else if (op === 'send' && client) {
    if (client.apiVersion >= 6 && client.who !== DEVICE && !pluginGrants.get(plugin)?.workspace) return send(client, { type: 'error', error: { code: 'FORBIDDEN', message: '플러그인이 plugin.json에 workspace를 선언하지 않았습니다.' } });
    const input = client.workspaceContract.clientMessage(message.message);
    if (input) void handleClientMessage(client, input);
    else send(client, { type: 'error', projectId: message.message?.projectId, error: { code: 'INVALID_INPUT', message: '지원하지 않는 메시지입니다.' } });
  } else if (op === 'api') {
    const id = message.id;
    if (!Number.isSafeInteger(id)) return;
    const reply = result => toApp({ ...address, op: 'api-result', id, ...result });
    if (!client) return reply({ ok: false, error: { code: 'NOT_FOUND', message: '세션이 없습니다.' } });
    pluginApi(client, message.action, message.input ?? {}, { confirmed: message.confirmed === true }).then(value => reply({ ok: true, value: value ?? null }), error => reply({ ok: false, error: errorValue(error) }));
  }
}
// Keeps a plugin session that stopped reading from piling up output in this process.
const pluginBufferTimer = setInterval(() => { for (const client of [...pluginSessions.values()]) if (client.bufferedAmount > PLUGIN_BUFFER) client.close(); }, 1000);
pluginBufferTimer.unref();
const startState = await readJson(path.join(dataRoot, 'app-state.json'), null);
applyAppState(startState);
await agentSettings.adopt(startState?.settings ?? {}, { cacheTtl: agentKeys.oldCacheTtl() }).catch(error => console.warn(`예전 설정을 CLI 설정으로 옮기지 못했습니다: ${error.message}`));
void agentSettings.adoptEffort(() => claudeInit(os.homedir(), () => claudeEnvOf(undefined)).then(init => init?.model)).catch(() => {});
// Runners that were live when the last server stopped are opened again, so what their agents do goes on being stored and told to their orchestrators.
// Once, when Orchestrator V1 is first known to be on (setOrchOn): at once without an app, else when the plugin config says so.
function startOrchestration() {
  orchStarted = true;
  void orchLedger.sweep().catch(() => {});
  void orchRunners.recover().catch(error => console.warn(`러너를 다시 열지 못했습니다: ${error.message}`)).then(() => orchRunners.sweep()).catch(() => {}).then(() => orchInbox.recover()).then(() => orchClaims.recover()).catch(() => {})
    // What came due while ADE was closed runs now, once the runners are back.
    .then(() => orchQueue.recover()).then(() => orchBlocked.sweep().catch(() => {})).catch(error => console.warn(`예약한 작업을 실행하지 못했습니다: ${error.message}`));
}
if (orchOn) startOrchestration();
void schedExecutor.recover().catch(error => console.warn(`스케줄러 실행을 이어받지 못했습니다: ${error.message}`)).then(() => schedEngine.start()).catch(error => console.warn(`스케줄을 시작하지 못했습니다: ${error.message}`));
applyMcpServers();
const wakatimeTimer = setInterval(() => wakatime.pulse(), PULSE / 4);
wakatimeTimer.unref();
// Heartbeat for lock(): keeps this server's locks fresh so only abandoned ones age out.
const lockTimer = setInterval(() => {
  const now = new Date();
  for (const project of projects.values()) fs.utimes(project.lockFile, now, now).catch(() => {});
}, LOCK_STALE_MS / 4);
lockTimer.unref();
function publishCache(project, id, terminal, value) {
  const key = JSON.stringify(value ?? null);
  if (key !== (terminal.cacheKey ?? 'null')) { terminal.cacheKey = key; broadcast(project, { type: 'terminal/cache', id, cache: value ?? null }); }
}
// A Claude over ssh is read from its own host: session state (busy/idle) and the transcript behind the cache timer, one ssh call per poll.
// Failures (a password prompt, a host that is down) back off instead of retrying every few seconds.
const ANSI_TEXT = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\x5c)|\x1b[()][A-Za-z0-9]/g;
async function pollRemoteClaude(project, id, terminal) {
  const remote = terminal.remoteClaude ??= createRemoteClaude();
  let output;
  try { output = await runRemote(terminal.sshCommand, remoteScript(remote.request)); }
  catch { terminal.remoteRetry = Date.now() + 30_000; return; }
  if (terminal.exited || !terminal.ssh || terminal.agent !== 'claude' || terminal.remoteClaude !== remote) return;
  const screen = terminal.buffer.text.slice(-16384).replace(ANSI_TEXT, '');
  const { state, cache } = remote.update(parseRemote(output), screen);
  terminal.remoteCache = cache;
  terminal.status.setRemote(state);
  broadcastStatus(project, id, terminal);
  publishCache(project, id, terminal, cache);
}
// Both pollers below look again only after a terminal printed something since their last look, or after QUIET_RECHECK_MS: an agent starting,
// working, finishing or an ssh session opening all print, and a quiet terminal (most of them, most of the time) then costs nothing.
const QUIET_RECHECK_MS = 30_000;
const quiet = (terminal, key) => terminal.activeAt === terminal[key]?.activeAt && Date.now() - terminal[key].at < QUIET_RECHECK_MS;
const remoteTimer = setInterval(() => {
  for (const project of projects.values()) for (const [id, terminal] of project.terminals) {
    if (terminal.exited || !terminal.ssh || terminal.agent !== 'claude' || !terminal.sshCommand || terminal.remotePolling || Date.now() < (terminal.remoteRetry ?? 0) || quiet(terminal, 'remoteLook')) continue;
    terminal.remotePolling = true; terminal.remoteLook = { activeAt: terminal.activeAt, at: Date.now() };
    void pollRemoteClaude(project, id, terminal).catch(() => {}).finally(() => { terminal.remotePolling = false; });
  }
}, 4000);
remoteTimer.unref();
// A terminal is "over ssh" while an ssh client runs anywhere below its shell. One process listing per tick serves every terminal.
const processTable = createProcessTable();
let sshPolling = false;
let sshLook = { key: '', at: 0 };
const COMMAND_SETTLE_MS = 5000;
// The process listing (`ps -A`, a process start every time) says which agent or ssh runs in each terminal. That only changes when a terminal
// opens or closes, a command is entered or interrupted (commandAt), or, rarely, by itself (a script starting an agent): so it is taken on
// those, or after QUIET_RECHECK_MS. In between the last answer stands, and only the per-terminal reads below follow the output.
const sshTimer = setInterval(async () => {
  if (sshPolling) return;
  const live = [...projects.values()].flatMap(project => [...project.terminals.values()].filter(terminal => !terminal.exited && terminal.native.pid));
  if (!live.length) { sshLook.key = ''; return; }
  const key = live.map(terminal => `${terminal.native.pid}:${terminal.commandAt ?? 0}`).join(',');
  // A command takes a moment to start its process, so the ticks within COMMAND_SETTLE_MS of one look again too.
  const scan = key !== sshLook.key || Date.now() - sshLook.at >= QUIET_RECHECK_MS || live.some(terminal => !terminal.procFound || (terminal.commandAt ?? 0) > sshLook.at - COMMAND_SETTLE_MS);
  // Nothing to scan and no terminal printed since its last read: nothing to do.
  if (!scan && live.every(terminal => quiet(terminal, 'cacheLook') || terminal.agent !== 'claude')) return;
  sshPolling = true;
  try {
    if (scan) {
      const roots = live.map(terminal => terminal.native.pid);
      const table = await processTable(roots, { maxAgeMs: 1000 }); if (!table) return; // the timer may use a listing up to a second old
      const found = terminalProcesses(table);
      for (const terminal of live) terminal.procFound = found(terminal.native.pid);
      sshLook = { key, at: Date.now() };
    }
    for (const project of projects.values()) for (const [id, terminal] of project.terminals) {
      if (terminal.exited || !terminal.native.pid) continue;
      const found = terminal.procFound; if (!found) continue;
      const { agentPid, ssh, sshCommand } = found, changedSsh = ssh !== Boolean(terminal.ssh);
      terminal.sshCommand = sshCommand;
      // An agent seen before the ssh session ended belongs to that remote host; the next session starts clean.
      if (changedSsh && !ssh) terminal.remoteAgent.reset();
      // Over ssh the agent's own OSC 7501 status report (app=claude-code) is as good as a banner, and survives a lost banner or title.
      const agent = ssh ? terminal.remoteAgent.agent ?? terminal.status.reported?.agent ?? null : found.agent;
      if (terminal.agent && agent !== terminal.agent && !ssh && terminal.status.reported?.agent !== agent) {
        terminal.status.clear();
        terminal.statusKey = 'null'; broadcast(project, { type: 'terminal/status', id, status: null });
      }
      // Each project may run Claude under its own account, whose folder holds this process's session file and transcript.
      let cache = null;
      if (agent === 'claude' && agentPid && !ssh) {
        // Busy terminals trigger a shared process scan, but only their own output should hurry a transcript read.
        if (terminal.agentPid === agentPid && quiet(terminal, 'cacheLook')) cache = terminal.cache;
        else {
          terminal.cacheLook = { activeAt: terminal.activeAt, at: Date.now() };
          const dir = await accounts.agentFolder('claude', agentPid, project.root).catch(() => null);
          const session = dir && await readLiveClaudeSession(dir, agentPid).catch(() => null);
          if (session) {
            await syncClaudeSession(project.directory, id, agentPid, dir, session).catch(() => {});
            cache = await readClaudeCache(dir, agentPid, terminal.cache, session).catch(() => null);
          }
        }
      } else terminal.cacheLook = undefined;
      if (terminal.exited || project.terminals.get(id) !== terminal) continue;
      terminal.cache = cache;
      // Over ssh the remote poller below owns the cache and the session state; it stops once the agent or the ssh session is gone.
      if (!(ssh && agent === 'claude') && terminal.remoteClaude) { terminal.remoteClaude = null; terminal.status.setRemote(null); }
      publishCache(project, id, terminal, ssh && agent === 'claude' ? terminal.remoteCache ?? null : cache?.value ?? null);
      if (ssh !== Boolean(terminal.ssh)) { terminal.ssh = ssh; broadcast(project, { type: 'terminal/ssh', id, ssh }); }
      // Usage readings look up which account this agent runs under.
      terminal.agentPid = !ssh && agentPid || null;
      if (terminal.agent !== agent || changedSsh) { terminal.agent = agent; broadcast(project, { type: 'terminal/agent', id, agent, ssh }); broadcastStatus(project, id, terminal); }
    }
  } catch (error) { console.warn(`터미널 프로세스 확인 실패: ${error.message}`); } finally { sshPolling = false; }
}, 3000);
sshTimer.unref();
// Whether anything in any open project would be cut off by restarting the app (the auto-updater asks over IPC before it does).
// Each reason names where it is and what runs: a working agent, a Claude with a background task or wakeup still pending, a command in a plain shell.
// Anything that cannot be verified counts as busy rather than being guessed idle; a terminal over ssh is only busy while its agent reports working.
async function busyReport() {
  const live = [...projects.values()].flatMap(project => [...project.terminals].filter(([, terminal]) => !terminal.exited).map(([id, terminal]) => ({ project, id, terminal })));
  // A plugin's workspace session in the middle of work would lose it to a restart just like a terminal would.
  const reasons = [...pluginSessions.values()].filter(client => !client.quiet).map(client => ({ project: '', terminal: client.plugin, kind: 'plugin' }));
  // A chat turn is a child of this server, so any restart (update or dev reload) ends it; an idle chat resumes from its session id and costs nothing.
  // Unless it runs in the pty-host: then it goes on through the restart like a terminal.
  const chats = [...projects.values()].flatMap(project => [...project.chats].map(([id, chat]) => ({ project, id, chat })));
  for (const { project, id, chat } of chats) if (chatBusy(chat)) reasons.push({ project: path.basename(project.root), terminal: id.slice(0, 6), kind: 'turn', agent: chat.agent, ...(chat.hosted && !ptyHostLost && { keeps: true }) });
  // Terminals in the pty-host keep running through an app restart; the updater then only waits for what does not.
  const keepsTerminals = Boolean(ptyHost && !ptyHostLost), keepsChats = Boolean(chatProcHost && !ptyHostLost);
  const kept = [];
  // `live`: what quitting would end (or leave running in the background), for the app's quit question.
  const running = chats.filter(item => item.chat.running);
  const liveCount = { terminals: live.length, chats: running.length, answering: running.filter(item => chatBusy(item.chat)).length, services: schedExecutor.procs().length };
  const report = () => ({ busy: reasons.length + kept.length > 0, keepsTerminals, keepsChats, live: liveCount, reasons: [...reasons, ...kept.map(item => keepsTerminals ? { ...item, keeps: true } : item)] });
  if (!live.length) return report();
  const table = await processTable(live.filter(item => item.terminal.native.pid).map(item => item.terminal.native.pid)).catch(() => null);
  const inspect = table && terminalProcesses(table);
  for (const { project, id, terminal } of live) {
    const where = { project: path.basename(project.root), terminal: terminal.cwd ? path.basename(terminal.cwd) : id.slice(0, 6) };
    const found = inspect && terminal.native.pid ? inspect(terminal.native.pid) : { agent: terminal.agent, agentPid: terminal.agentPid, ssh: Boolean(terminal.ssh), descendants: null };
    const working = terminal.status.status?.state === 'working';
    if (found.ssh) { if (working) kept.push({ ...where, kind: 'turn', agent: terminal.agent ?? undefined }); continue; }
    if (found.agent === 'claude' && found.agentPid) {
      if (working) { kept.push({ ...where, kind: 'turn', agent: 'claude' }); continue; }
      const dir = await accounts.agentFolder('claude', found.agentPid, project.root).catch(() => null);
      const result = dir ? await claudeBusy(dir, found.agentPid).catch(error => ({ busy: true, kind: 'unknown', detail: error.message })) : { busy: true, kind: 'unknown', detail: 'Claude 설정 폴더를 찾지 못했습니다' };
      if (result.busy) kept.push({ ...where, agent: 'claude', kind: result.kind, ...(result.detail && { detail: result.detail }) });
      continue;
    }
    if (found.agent) { if (working) kept.push({ ...where, kind: 'turn', agent: found.agent }); continue; }
    if (!found.descendants) { kept.push({ ...where, kind: working ? 'turn' : 'unknown', ...!working && { detail: '프로세스 목록을 읽지 못했습니다' } }); continue; }
    const [command] = runningCommands(found.descendants);
    if (command) {
      const first = command.command.match(/^"([^"]*)"|^\S+/) ?? [], name = (first[1] ?? first[0] ?? '').replaceAll('\\', '/').split('/').pop().replace(/\.exe$/i, '');
      kept.push({ ...where, kind: 'command', detail: name });
    }
  }
  return report();
}
if (verifyPluginsEnabled) {
  const { createVerifyPlugins } = await import('../../../scripts/verify/plugins.mjs');
  verifyPlugins = createVerifyPlugins({ dataRoot, verifyOut: process.env.VERIFY_OUT, appVersion,
    onTerminal: configurePlugins, onFeedback: status => fromApp({ type: 'feedback/status', status }),
    toServer: message => { fromApp(message); return true; }
  });
  if (!process.env.REAL_AGENTS && !process.env.AGENT_DIRS) {
    ({ verifyUsage } = await import('../../../scripts/verify/usage.mjs'));
  }
}
await startVite(server);
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(Number(process.env.ADE_PORT) || 0, '127.0.0.1', resolve); });
// `ADE_PORT` also names a chat worktree's port block (worktree-ports.js) in what this server starts. Its own listen port must not leak into a chat,
// shell or terminal outside a worktree, where a dev server reading it would take this server's port.
delete process.env.ADE_PORT;
void ledger.backfill(dataRoot).catch(error => console.warn(`사용 기록을 소급하지 못했습니다: ${error.message}`));
// Claude's model list is the CLI's own catalog file, which only the running CLI refreshes: a model the account gained meanwhile (Mythos after a CVP approval) would stay
// out of the picker until a chat happens to start the CLI. At start (a little later, so the window opens first) and then hourly, a stale catalog is refreshed by one short CLI start.
if (!process.env.NODE_TEST_CONTEXT && process.env.ADE_NO_AGENT_PROBE !== '1') {
  const syncClaudeCatalog = async () => {
    await refreshClaudeCatalog(undefined); // with an API key nothing is done (the list comes from the Models API); a refreshed catalog drops the cached probe
  };
  setTimeout(() => void syncClaudeCatalog(), 5000).unref();
  setInterval(() => void syncClaudeCatalog(), 3_600_000).unref();
}
origin = `http://127.0.0.1:${server.address().port}`;
taskQueue.begin(); // the queue starts what waits only now: the server answers and knows the chats that work
deskReady = true; void turnDesk();
void watchFeedback();
console.log(`무너에이드: ${origin}/#token=${bootstrap}`);
let closing = false;
// The 3 s poll records each Claude's session id; one last pass means an update restart resumes the conversation as it is now, not as of a few seconds ago.
// Bounded, because the app force-kills the server 5 s after asking it to stop.
async function syncSessionsBeforeExit() {
  const syncs = [];
  for (const project of projects.values()) for (const [id, terminal] of project.terminals) {
    if (terminal.exited || terminal.ssh || terminal.agent !== 'claude' || !terminal.agentPid) continue;
    syncs.push(accounts.agentFolder('claude', terminal.agentPid, project.root).then(dir => dir && syncClaudeSession(project.directory, id, terminal.agentPid, dir)).catch(() => {}));
  }
  await Promise.race([Promise.all(syncs), new Promise(resolve => setTimeout(resolve, 2000).unref())]);
}
// `keep: false` (the user quit the app): chats end instead of being left to the next server. Anything else (update, dev reload, background) keeps them.
// `quit`: the app itself quits (not a dev reload or an update that replaces only this server): processes the scheduler left running end with it.
async function shutdown({ keep = true, clearChatText = !keep, quit = true } = {}) {
  if (closing) return; closing = true; taskQueue.stop(); await deskHost.stop().catch(() => {}); clearInterval(taskTimer); clearInterval(awakeTimer); clearInterval(sshTimer); clearInterval(remoteTimer); clearInterval(wakatimeTimer); clearInterval(lockTimer); clearInterval(pasteTimer); clearInterval(pluginBufferTimer); feedbackQueue.stop(); feedbackProgress?.stop();
  clearInterval(chatTextTimer);
  await chatText.stop(clearChatText).catch(error => console.warn(`채팅 임시 파일 정리 실패: ${error.message}`));
  void schedEngine.stop(); // no new runs; what runs now is ended just below
  await schedSites.closeAll().catch(() => {});
  await schedExecutor.shutdown({ stopProcs: quit }).catch(error => console.warn(`스케줄러 실행 정리 실패: ${error.message}`));
  verifyPlugins?.close();
  for (const client of [...pluginSessions.values()]) client.close();
  await Promise.all([syncSessionsBeforeExit(), Promise.race([
    wakatime.drain(), new Promise(resolve => setTimeout(resolve, 2000).unref())
  ])]);
  processTable.close();
  // One project failing to release must not leave the rest locked.
  for (const project of [...projects.values()]) await closeProject(project, { force: true, detach: true, keepChats: keep }).catch(error => console.error(`프로젝트 종료 실패 ${project.root}: ${error.message}`));
  mcpGateway.close(); artifactPages.close(); roleWork.close();
  for (const client of clients) client.close(); wss.close(); server.close(); ptyHost?.close(); void vite?.close();
}
// Exit explicitly: the IPC channel to the app would otherwise keep the process alive after shutdown.
process.on('SIGINT', () => void shutdown({ clearChatText: true }).finally(() => process.exit(0))); process.on('SIGTERM', () => void shutdown({ clearChatText: true }).finally(() => process.exit(0)));
// The app that started this server is gone (it crashed or was killed, so it sent no `shutdown`): end like a quit that keeps the chats. Without this the server, its
// listener, the project locks it renews and every CLI under it outlived the app for good, and the next start could not open the same projects.
if (process.connected) process.on('disconnect', () => void shutdown({ keep: true }).finally(() => process.exit(0)));
// Every terminal lives in this process (outside `pnpm dev`), so one stray error in a callback must not end all of them.
process.on('uncaughtException', error => console.error(`처리되지 않은 오류: ${error?.stack || error}`));
process.on('unhandledRejection', error => console.error(`처리되지 않은 거부: ${error?.stack || error}`));
// The app asks over IPC because Windows has no SIGTERM for child processes.
function fromApp(message) {
  if (message?.type === 'shutdown') void shutdown({ keep: message.keep !== false, clearChatText: message.clearChatText, quit: message.quit !== false }).finally(() => process.exit(0));
  else if (message?.type === 'busy?') {
    const answer = report => process.send?.({ type: 'busy', id: message.id, ...report });
    busyReport().then(answer, error => answer({ busy: true, reasons: [{ project: '', terminal: '', kind: 'unknown', detail: error.message }] }));
  }
  else if (message?.type === 'plugins/terminal') configurePlugins(message.config);
  else if (message?.type === 'files/drop') {
    const input = message.input;
    const project = projects.get(input?.projectId);
    const reply = result => process.send?.({ type: 'files/drop-result', id: message.id, result });
    if (!project || closing) reply({ ok: false, error: '프로젝트를 먼저 여세요.' });
    else moveDroppedFiles(project.runtime.workspace, input).then(
      value => reply({ ok: true, value }), error => reply({ ok: false, error: errorValue(error).message }));
  }
  else if (message?.type === 'feedback/status' && message.status && typeof message.status === 'object') {
    const status = message.status;
    pluginFeedback = status.ok === true
      ? { ok: true, statusQuery: status.statusQuery === true, ...(typeof status.account === 'string' && { account: status.account.slice(0, 100) }) }
      : { ok: false, ...(typeof status.reason === 'string' && { reason: status.reason.slice(0, 200) }) };
    for (const socket of clients) send(socket, { type: 'feedback/changed' });
    feedbackQueue.kick(); feedbackProgress?.kick();
  }
  else if (message?.type === 'feedback/result' || message?.type === 'feedback/status-result') feedbackRequests.get(message.id)?.(message), feedbackRequests.delete(message.id);
  else if (message?.type === 'media/shrink-result') appShrink.answer(message);
  // A plugin host (in the main process) relays its workspace sessions to this process this way.
  else if (message?.type === 'plugin/workspace') pluginWorkspace(message);
  // A plugin's notice for the phone too (API v6 `notify { push: true }`): the remote-access plugin pushes it as it does the scheduler's notices.
  else if (message?.type === 'plugin/push' && PLUGIN_ID.test(message.plugin ?? '')) {
    const title = String(message.title ?? '').slice(0, 120), body = String(message.body ?? '').slice(0, 200);
    if (title || body) for (const socket of clients) if (socket.who === DEVICE) send(socket, { type: 'sched/changed', events: [{ kind: message.level === 'attention' ? 'needs' : 'done', title, body }] });
  }
  // What a plugin's process sends its open pages (API v6 `{ type: 'page', data }`).
  else if (message?.type === 'plugin/page' && PLUGIN_ID.test(message.plugin ?? '')
    && (message.panel !== undefined ? pluginScreen(message.plugin, message.panel) : [...pluginPages.list(), ...pluginPanels.list()].some(item => item.id === message.plugin))) {
    tellScreens({ type: 'plugin/page', plugin: message.plugin, ...(message.panel !== undefined && { panel: message.panel }), op: 'message', value: message.data ?? null });
  }
  // The plugins page of a remote device (desktop plugin-remote.js): what it shows changed, so it asks again. Never the state itself.
  else if (message?.type === 'plugins/changed') { for (const socket of clients) if (socket.who === DEVICE) send(socket, { type: 'plugins/changed' }); }
  // The app's own update (updater.js): its progress, the countdown and the restart reach every window and remote device.
  else if (message?.type === 'app/update-state') tellAppUpdate(message.state && typeof message.state === 'object' ? message.state : null);
}
process.on('message', fromApp);
