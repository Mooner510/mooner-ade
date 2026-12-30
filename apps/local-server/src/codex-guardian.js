import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The Codex terminal turns App Server's camelCase review notification back into a core
// GuardianAssessmentEvent before calling thread/approveGuardianDeniedAction. Keep the exact
// reviewed action, including its working directory and arguments, on the server.
function coreAction(action) {
  const { type } = action;
  const cwd = action.cwd;
  const source = action.source === 'shell' ? 'shell' : action.source === 'unifiedExec' ? 'unified_exec' : null;
  switch (type) {
    case 'command':
      if (source && typeof action.command === 'string' && typeof cwd === 'string') return { type, source, command: action.command, cwd };
      break;
    case 'execve':
      if (source && typeof action.program === 'string' && Array.isArray(action.argv)
        && action.argv.every(arg => typeof arg === 'string') && typeof cwd === 'string') return { type, source, program: action.program, argv: action.argv, cwd };
      break;
    case 'writeStdin':
      if (typeof action.approvalId === 'string' && typeof action.processId === 'string' && typeof action.stdin === 'string' && typeof cwd === 'string') {
        const uri = path.isAbsolute(cwd) ? pathToFileURL(cwd).href : /^(?:file|vscode-remote):\/\//.test(cwd) ? cwd : null;
        if (uri) return { type: 'write_stdin', approval_id: action.approvalId, process_id: action.processId, stdin: action.stdin, cwd: uri };
      }
      break;
    case 'applyPatch':
      if (typeof cwd === 'string' && Array.isArray(action.files) && action.files.every(file => typeof file === 'string')) return { type: 'apply_patch', cwd, files: action.files };
      break;
    case 'networkAccess': {
      const protocol = action.protocol === 'socks5Tcp' ? 'socks5_tcp' : action.protocol === 'socks5Udp' ? 'socks5_udp' : action.protocol;
      if (!['http', 'https', 'socks5_tcp', 'socks5_udp'].includes(protocol)) break;
      if (typeof action.host === 'string' && typeof action.target === 'string'
        && Number.isInteger(action.port) && action.port >= 0 && action.port <= 65535) {
        return { type: 'network_access', target: action.target, host: action.host, protocol, port: action.port };
      }
      break;
    }
    case 'mcpToolCall':
      if (typeof action.server === 'string' && typeof action.toolName === 'string') return { type: 'mcp_tool_call', server: action.server, tool_name: action.toolName, connector_id: action.connectorId ?? null, connector_name: action.connectorName ?? null, tool_title: action.toolTitle ?? null };
      break;
    case 'requestPermissions': {
      if (!action.permissions || typeof action.permissions !== 'object') break;
      const { network, fileSystem } = action.permissions;
      // The canonical entries are already in the core wire shape. On older servers,
      // read and write roots come in their original form.
      const file_system = fileSystem == null ? null : Array.isArray(fileSystem.entries)
        ? { entries: fileSystem.entries, ...(fileSystem.globScanMaxDepth != null && { glob_scan_max_depth: fileSystem.globScanMaxDepth }) }
        : { read: fileSystem.read ?? null, write: fileSystem.write ?? null };
      return { type: 'request_permissions', reason: action.reason ?? null, permissions: { network: network ?? null, file_system } };
    }
  }
  return null;
}

export function codexDeniedReview(notification) {
  const { review, reviewId, turnId, startedAtMs, completedAtMs, decisionSource } = notification;
  const action = notification.action ?? {};
  if (review?.status !== 'denied' || typeof reviewId !== 'string' || !reviewId) return null;
  let tool = '도구 실행';
  const input = {};
  switch (action.type) {
    case 'command': tool = 'Bash'; input.command = action.command; break;
    case 'execve': tool = 'Bash'; input.command = (Array.isArray(action.argv) && action.argv.join(' ')) || action.program; break;
    case 'writeStdin': tool = '터미널 입력'; input.description = typeof action.processId === 'string' ? `프로세스 ${action.processId}` : ''; break;
    case 'applyPatch': tool = 'Patch'; input.changes = Array.isArray(action.files) ? action.files.map(path => ({ path })) : []; break;
    case 'networkAccess': tool = '네트워크 접근'; input.description = action.target; break;
    case 'mcpToolCall': tool = `mcp__${action.server}__${action.toolName}`; break;
    case 'requestPermissions': tool = '권한 요청'; input.description = action.reason; break;
  }
  const event = { kind: 'auto_denied', toolUseId: reviewId, tool, input, reason: review.rationale ?? '' };
  const native = coreAction(action);
  if (!native || typeof turnId !== 'string' || !turnId || decisionSource !== 'agent') return { event };
  const payload = { id: reviewId, turn_id: turnId, started_at_ms: startedAtMs ?? 0, completed_at_ms: completedAtMs ?? null,
    status: 'denied', risk_level: review.riskLevel ?? null, user_authorization: review.userAuthorization ?? null,
    rationale: review.rationale ?? null, decision_source: decisionSource, action: native };
  // Input sent to an existing terminal can contain a secret. The preview describes that input
  // without putting it in chat state; only the native approval request uses the exact string.
  const details = action.type === 'writeStdin' ? { type: action.type, processId: action.processId, cwd: action.cwd, inputLength: action.stdin.length } : action;
  return { event, payload, details: JSON.stringify(details, null, 2) };
}
