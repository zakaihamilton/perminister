function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

// The destination comes from a validated authorization action. Ending the form
// submission here lets navigation continue under the new document's policy.
export function authorizationNavigationResponse(destination: string): Response | null {
  let target: URL;
  try {
    target = new URL(destination);
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(target.protocol) || target.username || target.password) return null;
  const href = escapeHtml(target.toString());
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${href}">
<title>Returning to your app — Perminister</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px system-ui,sans-serif;color:#24251f;background:#f6f5f1}main{max-width:28rem;margin:24px;padding:32px;background:white;border:1px solid #ded9ce;border-radius:12px}a{color:#2d527f}h1{font-size:1.6rem}</style>
</head><body><main><p>Perminister identity</p><h1>Returning to your app</h1>
<p>Your browser will continue automatically.</p><a href="${href}">Continue to your app</a></main></body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
