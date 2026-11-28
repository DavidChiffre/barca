// Cloudflare Pages Function: shared trip state for Barca, stored in Workers KV.
//
// Bindings and variables (Pages project → Settings):
//   BARCA_KV            KV namespace binding
//   ACCESS_TEAM_DOMAIN  e.g. "obake.cloudflareaccess.com"
//   ACCESS_AUD          the Access application's Audience (AUD) tag
//
// Every request must carry a valid Cloudflare Access JWT. If the variables
// are missing the API refuses all requests, so it can never be left open.

const KEYS = ['barca-photo-pins', 'barca-checklist', 'barca-edits', 'barca-day-order'];
const MAX_BYTES = 20 * 1024 * 1024;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });

let certCache = { at: 0, keys: null, team: null };

function b64url(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

async function accessKeys(team) {
  if (certCache.keys && certCache.team === team && Date.now() - certCache.at < 3600_000) {
    return certCache.keys;
  }
  const resp = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!resp.ok) throw new Error('certs');
  const { keys } = await resp.json();
  certCache = { at: Date.now(), keys, team };
  return keys;
}

async function authorised(request, env) {
  const team = (env.ACCESS_TEAM_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  const aud = env.ACCESS_AUD;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!team || !aud || !token) return false;
  try {
    const [h, p, s] = token.split('.');
    const header = JSON.parse(new TextDecoder().decode(b64url(h)));
    const payload = JSON.parse(new TextDecoder().decode(b64url(p)));
    const jwk = (await accessKeys(team)).find(k => k.kid === header.kid);
    if (!jwk || header.alg !== 'RS256') return false;
    const key = await crypto.subtle.importKey(
      'jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5', key, b64url(s), new TextEncoder().encode(`${h}.${p}`)
    );
    if (!ok) return false;
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const now = Math.floor(Date.now() / 1000);
    return auds.includes(aud) && payload.exp > now && payload.iss === `https://${team}`;
  } catch {
    return false;
  }
}

export async function onRequest({ request, env }) {
  if (!(await authorised(request, env))) return json({ error: 'unauthorised' }, 401);
  if (!env.BARCA_KV) return json({ error: 'BARCA_KV binding missing' }, 500);

  if (request.method === 'GET') {
    const rows = {};
    await Promise.all(KEYS.map(async k => {
      const rec = await env.BARCA_KV.get(k, 'json');
      if (rec) rows[k] = rec;
    }));
    return json({ rows });
  }

  if (request.method === 'POST') {
    const text = await request.text();
    if (text.length > MAX_BYTES) return json({ error: 'too large' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
    const { key, value, updated_at, updated_by } = body || {};
    const ts = Number(updated_at);
    if (!KEYS.includes(key) || value === undefined || !Number.isFinite(ts)) {
      return json({ error: 'bad request' }, 400);
    }
    const existing = await env.BARCA_KV.get(key, 'json');
    if (existing && existing.updated_at > ts) return json({ kept: 'server', row: existing });
    const row = { value, updated_at: ts, updated_by: String(updated_by || '') };
    await env.BARCA_KV.put(key, JSON.stringify(row));
    return json({ kept: 'client' });
  }

  return json({ error: 'method not allowed' }, 405);
}
