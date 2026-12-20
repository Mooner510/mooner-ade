// Ctrl/Cmd+Enter in a question card or an AI form sends it. A Korean or Japanese syllable that is still being composed makes the browser report the key as
// part of the composition (`isComposing`, keyCode 229, `key` "Process" on some platforms), and the old check "not while composing" then dropped the very
// key the person pressed after typing: the first press did nothing. The key itself is recognised either way, and the send waits a tick so the
// composition's last input event has reached the field's state first.
export function isSendKey(event: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean }): boolean {
  if (!(event.ctrlKey || event.metaKey)) return false;
  return event.key === 'Enter' || (event.key === 'Process' && (event.code === 'Enter' || event.code === 'NumpadEnter'));
}
export const afterInput = (run: () => void) => { setTimeout(run, 0); };
