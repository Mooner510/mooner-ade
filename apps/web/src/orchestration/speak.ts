import type { Orchestrator } from './store';

// What the user says about a card goes to the orchestrator as their own message (the conversation takes it as if it was typed: ChatPane `ade:ui-send`).
// It answers whether a conversation took it (false: that chat is not on screen, not ready, or the user declined to send), so the screen can bring the card back.
export const speak = (orch: Pick<Orchestrator, 'chatId'>, text: string) => new Promise<boolean>(resolve => {
  const detail: { chatId: string; text: string; claimed?: boolean; sent(ok: boolean): void } = { chatId: orch.chatId, text, sent: resolve };
  window.dispatchEvent(new CustomEvent('ade:ui-send', { detail }));
  if (!detail.claimed) resolve(false);
});
