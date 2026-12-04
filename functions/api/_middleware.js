// Cloudflare Access check for every /api/* route. Fails closed: if the
// ACCESS_TEAM_DOMAIN / ACCESS_AUD variables are missing, nothing gets through.

const deny = () =>
  new Response(JSON.stringify({ error: 'unauthorised' }), {
    status: 401,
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

export async function onRequest({ request, env, next }) {
  if (!(await authorised(request, env))) return deny();
  return next();
}
