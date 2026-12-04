// Tells the desktop shell that the person looked at a terminal or a chat whose agent had finished or asked something, so the remote-access
// plugin can drop a push held back about it (apps/desktop/src/activity.js, `app/activity`). No-op in a browser and on a phone.
type Desktop = { seen?(id: string): void };
export const reportSeen = (id: string) => (window as unknown as { adeDesktop?: Desktop }).adeDesktop?.seen?.(id);
