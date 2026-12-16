// POST /api/verify   body: { "token": "<turnstile response token>" }
// Validates the Turnstile token server-side with Siteverify. Only on success does it
// return the region list the browser needs to run the test, plus the visitor's network
// context from Cloudflare's request.cf object (public IP, ISP, approximate location).

import { REGIONS } from '../../lib/regions.js';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const EXPECTED_ACTION = 'latency-test';
// Cloudflare's documented dummy secret keys start with this prefix. Dummy tokens report a
// placeholder hostname/action, so those checks are skipped for test keys only.
const TEST_SECRET_PREFIX = '1x0000000000000000000000000000000';

export async function onRequestPost({ request, env }) {
  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    return json({ ok: false, error: 'TURNSTILE_SECRET_KEY is not configured.' }, 500);
  }

  // Parse and sanity-check the token (Turnstile tokens are at most 2048 characters)
  let token = '';
  try {
    const body = await request.json();
    token = typeof body?.token === 'string' ? body.token : '';
  } catch {
    /* fall through to the empty-token check */
  }
  if (!token || token.length > 2048) {
    return json({ ok: false, error: 'Missing or invalid verification token.' }, 400);
  }

  const remoteip = request.headers.get('CF-Connecting-IP') || '';

  // Call Siteverify
  let outcome;
  try {
    const form = new FormData();
    form.append('secret', secret);
    form.append('response', token);
    if (remoteip) form.append('remoteip', remoteip);
    form.append('idempotency_key', crypto.randomUUID());

    const res = await fetch(SITEVERIFY_URL, { method: 'POST', body: form });
    outcome = await res.json();
  } catch {
    return json({ ok: false, error: 'Verification service unavailable. Please try again.' }, 502);
  }

  if (!outcome?.success) {
    return json(
      { ok: false, error: 'Verification failed. Please refresh and try again.', codes: outcome?.['error-codes'] || [] },
      403,
    );
  }

  // For real keys, bind the token to this hostname and action
  const isTestKey = secret.startsWith(TEST_SECRET_PREFIX);
  if (!isTestKey) {
    const host = new URL(request.url).hostname;
    if (outcome.hostname !== host) {
      return json({ ok: false, error: 'Verification hostname mismatch.' }, 403);
    }
    if (outcome.action !== EXPECTED_ACTION) {
      return json({ ok: false, error: 'Verification action mismatch.' }, 403);
    }
  }

  const cf = request.cf || {};
  return json({
    ok: true,
    regions: REGIONS,
    client: {
      ip: remoteip || null,
      isp: cf.asOrganization || null,
      asn: cf.asn || null,
      city: cf.city || null,
      region: cf.region || null,
      country: cf.country || null,
      cfColo: cf.colo || null,
      // IP-based approximate coordinates (city level). Wrong if the visitor is behind a VPN/SASE tunnel.
      lat: cf.latitude != null ? Number(cf.latitude) : null,
      lon: cf.longitude != null ? Number(cf.longitude) : null,
    },
  });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
