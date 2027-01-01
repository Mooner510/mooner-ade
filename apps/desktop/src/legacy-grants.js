// The one place where the app knows a plugin from outside by name. The remote-access plugin before API v8 could not declare what it needs of the app
// (plugin.json `host`), so a version of it that is still installed gets what it always had. Delete this file once those versions are no longer in use.
const BEFORE_V8 = { 'mooner-remote': ['devices', 'clipboard', 'peers', 'console', 'self-update'] };
export const legacyGrants = manifest => manifest?.apiVersion < 8 && Object.hasOwn(BEFORE_V8, manifest.id) ? BEFORE_V8[manifest.id] : [];
