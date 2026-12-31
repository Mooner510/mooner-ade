// An account's name on the phone's status line: the part of an e-mail before the @, unless another account of the same agent has the same one.
// A long-lived token keeps the word that tells it from the sign-in of the same e-mail: "me (토큰)".
type Named = { id: string; kind?: string; label: string; hint?: string; identity?: { email?: string } };
const EMAIL = /^([^@\s]+)@[^@\s]+?( \(토큰\))?$/;
const short = (name: string) => { const parts = EMAIL.exec(name.trim()); return parts && `${parts[1]}${parts[2] ?? ''}`; };
const before = (name = '') => (short(name) ?? name.trim()).toLowerCase();
export function shortAccountName(account: Named, accounts: Named[] | null): string {
  const name = short(account.label);
  if (!name || !accounts) return account.label; // named by the user, a key, or the others are not known yet
  const taken = accounts.some(other => other.id !== account.id && [other.label, other.identity?.email && `${other.identity.email}${other.kind === 'token' ? ' (토큰)' : ''}`].some(text => before(text) === name.toLowerCase()));
  return taken ? account.label : name;
}
