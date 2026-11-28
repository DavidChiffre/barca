const SYNC_KEYS = ['barca-photo-pins', 'barca-checklist', 'barca-edits', 'barca-day-order'];
const META_KEY = 'barca-sync-meta';
const DEVICE_KEY = 'barca-device-id';
const POLL_MS = 15000;

const origSetItem = Storage.prototype.setItem;
let cfg = null;
let deviceId = null;
let meta = {};
const pending = new Set();
let pushTimer = null;

function getDeviceId() {
  if (deviceId) return deviceId;
  let id = null;
  try { id = localStorage.getItem(DEVICE_KEY); } catch {}
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : 'dev-' + Math.random().toString(36).slice(2));
    try { localStorage.setItem(DEVICE_KEY, id); } catch {}
  }
  deviceId = id;
  return id;
}

function loadMeta() {
  try { meta = JSON.parse(localStorage.getItem(META_KEY)) || {}; } catch { meta = {}; }
}

function saveMeta() {
  try { origSetItem.call(localStorage, META_KEY, JSON.stringify(meta)); } catch {}
}

Storage.prototype.setItem = function (key, value) {
  origSetItem.call(this, key, value);
  if (this === localStorage && SYNC_KEYS.includes(key)) {
    meta[key] = { ts: Date.now(), by: getDeviceId() };
    saveMeta();
    schedulePush(key);
  }
};

function schedulePush(key) {
  pending.add(key);
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushPending, 800);
}

async function pushPending() {
  if (!cfg) { pending.clear(); return; }
  const keys = [...pending];
  pending.clear();
  for (const key of keys) {
    let raw;
    try { raw = localStorage.getItem(key); } catch { continue; }
    if (raw == null) continue;
    try {
      await fetch(cfg.endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key,
          value: JSON.parse(raw),
          updated_at: meta[key] ? meta[key].ts : Date.now(),
          updated_by: getDeviceId()
        })
      });
    } catch {}
  }
}

async function pull() {
  if (!cfg) return;
  let rows;
  try {
    // redirect: 'manual' so an expired Access session (a redirect to the
    // login page) is skipped quietly instead of being parsed as data.
    const resp = await fetch(cfg.endpoint, {
      credentials: 'same-origin',
      redirect: 'manual',
      headers: { Accept: 'application/json' }
    });
    if (!resp.ok || !(resp.headers.get('Content-Type') || '').includes('json')) return;
    ({ rows } = await resp.json());
  } catch { return; }
  for (const key of SYNC_KEYS) {
    const row = rows && rows[key];
    const local = meta[key];
    if (!row) {
      // Server has nothing yet (e.g. first run after leaving Supabase):
      // seed it from this device.
      if (localStorage.getItem(key) != null) schedulePush(key);
      continue;
    }
    const rowTs = Number(row.updated_at);
    if (local && rowTs <= local.ts) {
      if (rowTs < local.ts) schedulePush(key);
      continue;
    }
    origSetItem.call(localStorage, key, JSON.stringify(row.value));
    meta[key] = { ts: rowTs, by: row.updated_by || null };
    saveMeta();
    window.dispatchEvent(new CustomEvent('barca:remote', { detail: { key } }));
  }
}

export function initSync() {
  cfg = window.BARCA_CONFIG || null;
  if (!cfg || !cfg.endpoint) return;
  getDeviceId();
  loadMeta();
  pull();
  setInterval(pull, POLL_MS);
  window.addEventListener('focus', pull);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pull();
  });
}
