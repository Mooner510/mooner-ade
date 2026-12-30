// An account's name on the phone's status line: the part of an e-mail before the @, unless another account of the same agent has the same one.
type Named = { id: string; label: string; hint?: string; identity?: { email?: string } };
const EMAIL = /^([^@\s]+)@[^@\s]+$/;
const before = (name = '') => (EMAIL.exec(name.trim())?.[1] ?? name.trim()).toLowerCase();
export function shortAccountName(account: Named, accounts: Named[] | null): string {
  const name = EMAIL.exec(account.label.trim())?.[1];
  if (!name || !accounts) return account.label; // named by the user, a key, or the others are not known yet
  const taken = accounts.some(other => other.id !== account.id && [other.label, other.identity?.email].some(text => before(text) === name.toLowerCase()));
  return taken ? account.label : name;
}
