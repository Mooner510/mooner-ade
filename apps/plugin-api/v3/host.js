// API v3 = v2 plus chat slash commands and feedback proposals (docs/PLUGINS.md "채팅 명령", "피드백 제안"):
// - `slashCommands` in plugin.json: commands the chat's `/` menu offers while the plugin runs. Choosing one sends the plugin's prompt file
//   (with `$ARGUMENTS` replaced by what was typed after the name) to the chat's agent, as if the person had typed it.
// - `feedback/propose` (workspace): MoonerADE shows the feedback in a native dialog and submits it only when the person says so (workspace.js).
// - `init.apiVersions`: the plugin API versions this MoonerADE runs, so a plugin can tell what the app it runs in supports.
// v3 reuses v1's and v2's modules: retiring those means moving what v3 uses here first (apps/desktop/plugin-api-package.mjs drops them).
import { fail, plainText, str, UNSAFE_TEXT } from '../metadata.js';
import * as v2 from '../v2/host.js';

export const { validView, validBadge, pluginTerminal, actionValues, consoleEvent, consoleRequest, onMessage } = v2;

const features = Object.freeze(['view.setup', 'view.lists', 'view.document', 'view.password', 'view.folder', 'header', 'updates', 'hub',
  'workspace.quiet', 'workspace.lazyOutput', 'confirm.alt', 'console', 'console.pty', 'slashCommands', 'feedback.propose']);
export const SLASH_NAME = /^[a-z][a-z0-9-]{1,31}$/;
export const MAX_SLASH = 8, MAX_PROMPT = 16 * 1024;

export function validManifest(value, identity) {
  const manifest = v2.validManifest(value, identity);
  if (value.slashCommands !== undefined) {
    if (!Array.isArray(value.slashCommands) || value.slashCommands.length > MAX_SLASH) throw fail('slashCommands 항목이 올바르지 않습니다.');
    const seen = new Set();
    manifest.slashCommands = value.slashCommands.map(command => {
      if (!command || typeof command !== 'object' || !SLASH_NAME.test(command.name ?? '') || seen.has(command.name)) throw fail('slashCommands의 name이 올바르지 않습니다.');
      seen.add(command.name);
      if (!str(command.description, 200) || UNSAFE_TEXT.test(command.description)) throw fail(`/${command.name}의 description이 올바르지 않습니다.`);
      if (command.hint !== undefined && (!str(command.hint, 60) || UNSAFE_TEXT.test(command.hint))) throw fail(`/${command.name}의 hint가 올바르지 않습니다.`);
      const prompt = promptPath(command.prompt, command.name);
      return { name: command.name, description: plainText(command.description), ...(command.hint !== undefined && { hint: command.hint }), prompt };
    });
  }
  return manifest;
}
// Same rules as every other path in plugin.json (v1 `relative`): inside the plugin folder, forward slashes, no `..`, no `:`.
function promptPath(value, name) {
  if (!str(value, 200) || /^[\\/]|[\\:]/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..') || !/\.md$/.test(value)) throw fail(`/${name}의 prompt는 플러그인 폴더 안의 .md 파일이어야 합니다.`);
  return value;
}

export function encode(message, context = {}) {
  return message.type === 'init' ? { ...message, features: [...features], apiVersions: [...(context.apiVersions ?? [])] } : message;
}
