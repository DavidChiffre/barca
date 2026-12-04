// Cloudflare Pages Function: shared trip state for Barca, stored in Workers KV.
// Access is enforced by functions/api/_middleware.js.

const KEYS = ['barca-photo-pins', 'barca-checklist', 'barca-edits', 'barca-day-order'];
const MAX_BYTES = 20 * 1024 * 1024;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });

export async function onRequest({ request, env }) {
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
