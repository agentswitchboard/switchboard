/** Fixture entry runs after Miniflare restores the request URL and fetch metadata. */
export const splitOriginRouterSource = `
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set('host', url.host);
    if (url.pathname === '/__split-origin/headers') {
      return Response.json({ origin: headers.get('origin'), site: headers.get('sec-fetch-site'), mode: headers.get('sec-fetch-mode') });
    }
    if (url.hostname === 'auth.switchboard.test' && url.pathname === '/__split-origin/sibling') {
      const appOrigin = 'https://app.switchboard.test:' + url.port;
      return new Response('<!doctype html><link rel="icon" href="data:,"><title>Sibling-origin request fixture</title>', {
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; img-src data:; connect-src " + appOrigin }
      });
    }
    return (url.hostname === 'app.switchboard.test' ? env.APP : env.AUTH).fetch(new Request(request, { headers }));
  }
};
`;
