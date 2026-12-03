// The width of the orchestrator's conversation column in the orchestration mode (docs/ORCHESTRATOR.md): the divider between it and the task
// detail is dragged, and the width is saved with the other settings (settings.orchestrationChatWidth). The sidebar keeps its own divider
// (settings.sidebarWidth), shared with the ADE mode.
// `fallback` 0: no width dragged, the column takes `share` percent of the screen (a fixed 440px left most of a wide screen to a short task).
export const CHAT_WIDTH = { min: 320, max: 1200, fallback: 0, share: 42 };
// What 0.7.0-beta9 and earlier stored when nothing was dragged: read as no width.
const OLD_DEFAULT = 440;
// The task detail never gets narrower than this; a screen too narrow for both stacks them instead (orchestration.css, @container).
export const DETAIL_MIN = 360;
export const STACK_BELOW = CHAT_WIDTH.min + DETAIL_MIN;

// A saved value from any version: a whole number inside the range, else the default.
export const normalizeChatWidth = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value !== 0 && value !== OLD_DEFAULT ? Math.min(CHAT_WIDTH.max, Math.max(CHAT_WIDTH.min, Math.round(value))) : CHAT_WIDTH.fallback;
// The column's width as CSS: what was dragged, else the share.
export const chatWidthCss = (width: number) => width ? `${width}px` : `${CHAT_WIDTH.share}%`;
// What a drag or a key may set while the body is `body` pixels wide: the column keeps its minimum, and the detail keeps its own.
export const clampChatWidth = (value: number, body: number) => {
  const room = body > 0 ? Math.max(CHAT_WIDTH.min, body - DETAIL_MIN) : CHAT_WIDTH.max;
  return Math.min(CHAT_WIDTH.max, room, Math.max(CHAT_WIDTH.min, Math.round(value)));
};
