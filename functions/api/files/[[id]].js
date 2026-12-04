// Wallet files (ticket PDFs and images), shared between devices via Workers KV.
// Access is enforced by functions/api/_middleware.js.
//   GET    /api/files       -> { files: { id: { name, type, updated_at, size } } }
//   GET    /api/files/:id   -> { name, type, data, updated_at }   (data is a data: URL)
//   PUT    /api/files/:id   <- { name, type, data, updated_at }
//   DELETE /api/files/:id

const PREFIX = 'file:';
const MAX_BYTES = 20 * 1024 * 1024;
const ID = /^[a-z0-9-]{1,64}$/;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });

export async function onRequest({ request, env, params }) {
  const kv = env.BARCA_KV;
  if (!kv) return json({ error: 'BARCA_KV binding missing' }, 500);
  const id = (params.id || [])[0];
  const method = request.method;

  if (!id) {
    if (method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const files = {};
    let cursor;
    do {
      const page = await kv.list({ prefix: PREFIX, cursor });
      for (const k of page.keys) files[k.name.slice(PREFIX.length)] = k.metadata || {};
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor);
    return json({ files });
  }

  if (!ID.test(id) || (params.id || []).length > 1) return json({ error: 'bad id' }, 400);
  const key = PREFIX + id;

  if (method === 'GET') {
    const { value, metadata } = await kv.getWithMetadata(key);
    if (value == null) return json({ error: 'not found' }, 404);
    return json({ ...(metadata || {}), data: value });
  }

  if (method === 'PUT') {
    const text = await request.text();
    if (text.length > MAX_BYTES) return json({ error: 'too large' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
    const { name, type, data } = body || {};
    const updated_at = Number(body?.updated_at) || Date.now();
    if (typeof data !== 'string' || !data.startsWith('data:')) return json({ error: 'bad data' }, 400);
    const metadata = { name: String(name || id).slice(0, 200), type: String(type || ''), updated_at, size: data.length };
    await kv.put(key, data, { metadata });
    return json({ ok: true, ...metadata });
  }

  if (method === 'DELETE') {
    await kv.delete(key);
    return json({ ok: true });
  }

  return json({ error: 'method not allowed' }, 405);
}
