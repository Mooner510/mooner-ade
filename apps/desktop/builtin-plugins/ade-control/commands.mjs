// What the ADE control tools can ask the window for. Shared by the host (which checks) and the MCP server (which lists them to the agent).
// The window's commands an agent may run (Workspace.tsx allCommands; `new<agent>`/`split<agent>` start an agent in the user's default mode).
export const COMMANDS = ['newTab', 'launcher', 'newclaude', 'newcodex', 'newcursor', 'splitclaude', 'splitcodex', 'splitcursor', 'splitRight', 'splitDown',
  'closeTab', 'renameTab', 'nextTab', 'prevTab', 'moveTabUp', 'moveTabDown', 'detachPane', 'closePane', 'preset', 'zoom', 'equalize', 'focusNext', 'focusPrev', 'focusChat',
  'movePaneTo', 'mergeTab', 'swapPane', 'openFile', 'nextEditorTab', 'prevEditorTab', 'toggleTree', 'errors', 'gitLog', 'branch', 'chatWorktrees', 'palette', 'theme', 'feedback', 'feedbackCapture',
  'usage', 'plugins', 'settings', 'changelog', 'keyGuide', 'tutorial', 'toggleProjects', 'nextProject', 'prevProject', 'addProject', 'closeProject', 'nextAttention', 'prevAttention'];
export const SECTIONS = ['appearance', 'terminal', 'ai', 'chat', 'status', 'git', 'wakatime', 'plugins', 'feedback', 'keys', 'about'];
// ade_open's targets: a settings section or a window, as the command that opens it.
export const OPEN = { changelog: 'changelog', usage: 'usage', feedback: 'feedback', plugins: 'plugins', git: 'gitLog', palette: 'palette', keys: 'keyGuide', settings: 'settings' };
export const TARGETS = [...Object.keys(OPEN), ...SECTIONS.map(section => `settings:${section}`)];
