// The agents reach ADE's own MCP endpoints on 127.0.0.1 (mcp-shared.mjs). Behind a company proxy (HTTP_PROXY / HTTPS_PROXY in the environment) an HTTP client may
// send even that through the proxy, where the call fails and the server shows as broken; a stdio server was never affected. Loopback is always exempt.
export function withLoopbackNoProxy(env) {
  const add = value => [...new Set([...String(value ?? '').split(',').map(item => item.trim()).filter(Boolean), '127.0.0.1', 'localhost', '[::1]'])].join(',');
  return { ...env, NO_PROXY: add(env.NO_PROXY ?? env.no_proxy), no_proxy: add(env.no_proxy ?? env.NO_PROXY) };
}
