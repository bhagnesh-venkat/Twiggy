// A small home page, served by Express itself. On Vercel, files in public/ may be served
// by the CDN before a request reaches this route; this is the safety net if they are not.
export const HOME_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Twiggy</title>
</head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem;">
  <h1>Twiggy is running</h1>
  <p>Backend and MCP server are live. The Genie chat app arrives soon.</p>
  <ul>
    <li><a href="/api/health">/api/health</a>: status check</li>
    <li><code>POST /api/eval/token</code>: get a test token</li>
    <li><code>/mcp</code>: MCP server (Streamable HTTP, bearer token)</li>
  </ul>
</body>
</html>
`;