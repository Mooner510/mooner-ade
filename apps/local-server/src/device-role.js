// Who asks: null is this PC's own window, a plugin id is that plugin, and this is a person's own device (a phone, another PC), whichever plugin carries
// it. The desktop says so when it opens the session (plugin-core.js: the plugin declared `host: ["devices"]` and the user approved it), never the
// plugin. It is no valid plugin id, so no plugin can be called this.
export const DEVICE = '@device';
