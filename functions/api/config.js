// GET /api/config
// Returns the public Turnstile site key so it lives in Pages environment variables,
// not in the HTML. The site key is public by design; the secret key never leaves the server.

export async function onRequestGet({ env }) {
  if (!env.TURNSTILE_SITE_KEY) {
    return json({ ok: false, error: 'TURNSTILE_SITE_KEY is not configured.' }, 500);
  }
  return json({ ok: true, siteKey: env.TURNSTILE_SITE_KEY });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
