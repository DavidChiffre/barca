import { getWalletItems, getStep } from './data.js';
import { t, localized } from './i18n.js';

const DB_NAME = 'barca-wallet', STORE = 'files';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getFile(id) {
  const db = await openDB();
  return new Promise(resolve => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

async function saveFile(id, data) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(data, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteFile(id) {
  const db = await openDB();
  return new Promise(resolve => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
  });
}

async function listLocalIds() {
  const db = await openDB();
  return new Promise(resolve => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });
}

// --- Cross-device sync through the same-origin Pages Function (/api/files) ---

const filesEndpoint = () => window.BARCA_CONFIG?.filesEndpoint || null;
const apiOpts = extra => Object.assign({ credentials: 'same-origin', redirect: 'manual' }, extra);

async function api(path, opts) {
  const base = filesEndpoint();
  if (!base) return null;
  try {
    const resp = await fetch(base + path, apiOpts(opts));
    if (!resp.ok || !(resp.headers.get('Content-Type') || '').includes('json')) return null;
    return await resp.json();
  } catch { return null; }
}

async function remotePut(id, rec) {
  const res = await api('/' + id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: rec.name, type: rec.type, data: rec.data, updated_at: rec.updated_at })
  });
  if (res?.ok) await saveFile(id, { ...rec, synced: true });
  return !!res?.ok;
}

async function remoteFetch(id) {
  const res = await api('/' + id, { headers: { Accept: 'application/json' } });
  if (!res?.data) return null;
  const rec = { name: res.name, type: res.type, data: res.data, updated_at: res.updated_at || 0, synced: true };
  await saveFile(id, rec);
  return rec;
}

let syncing = null;
async function syncFiles() {
  const list = await api('', { headers: { Accept: 'application/json' } });
  if (!list?.files) return false;
  let changed = false;
  for (const [id, meta] of Object.entries(list.files)) {
    const local = await getFile(id);
    if (!local || (local.updated_at || 0) < (meta.updated_at || 0)) {
      if (await remoteFetch(id)) changed = true;
    } else if (!local.synced && (local.updated_at || 0) > (meta.updated_at || 0)) {
      await remotePut(id, local);
    }
  }
  for (const id of await listLocalIds()) {
    if (list.files[id]) continue;
    const local = await getFile(id);
    if (!local) continue;
    if (local.synced) { await deleteFile(id); changed = true; }
    else await remotePut(id, { ...local, updated_at: local.updated_at || Date.now() });
  }
  return changed;
}

export async function initWallet(el) {
  if (!el.dataset.walletReady) {
    el.dataset.walletReady = '1';
    el.addEventListener('click', handleClick);
    el.addEventListener('change', handleImport);
  }
  await render(el);
  if (!syncing) {
    syncing = syncFiles().finally(() => { syncing = null; });
    if (await syncing) await render(el);
  }
}

async function render(el) {
  const items = getWalletItems();
  let html = '<div class="wallet-list">';
  for (const item of items) {
    const file = await getFile(item.id);
    const step = getStep(item.stepId);
    html += `
      <div class="wallet-item" data-id="${item.id}">
        <div class="wallet-info">
          <div class="wallet-label">${localized(item.label)}</div>
          ${step ? `<div class="wallet-step">${localized(step.title)}</div>` : ''}
        </div>
        <div class="wallet-actions">
          ${file ? `<button class="btn-sm" data-action="view" data-id="${item.id}">View</button><button class="btn-sm danger" data-action="delete" data-id="${item.id}">✕</button>` : `<label class="btn-sm add-label"><input type="file" accept="image/*,application/pdf" data-action="import" data-id="${item.id}" hidden>+ Add</label>`}
        </div>
      </div>`;
  }
  html += '</div>';

  const refs = items.filter(i => {
    const step = getStep(i.stepId);
    return step?.bookingUrl;
  });
  if (refs.length) {
    html += '<h3 class="wallet-section">Booking links</h3><div class="wallet-links">';
    for (const item of refs) {
      const step = getStep(item.stepId);
      if (step?.bookingUrl) {
        html += `<a href="${step.bookingUrl}" target="_blank" rel="noopener" class="wallet-link">${localized(item.label)} →</a>`;
      }
    }
    html += '</div>';
  }

  el.innerHTML = html;
}

async function handleClick(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === 'view') showViewer(id);
  if (action === 'delete') {
    if (!confirm('Remove this ticket from the wallet on all devices?')) return;
    await deleteFile(id);
    api('/' + id, { method: 'DELETE' });
    await render(e.currentTarget);
  }
}

async function handleImport(e) {
  const input = e.target.closest('[data-action="import"]');
  if (!input?.files?.length) return;
  const file = input.files[0];
  const reader = new FileReader();
  const el = e.currentTarget;
  reader.onload = async () => {
    const rec = { name: file.name, type: file.type, data: reader.result, updated_at: Date.now(), synced: false };
    await saveFile(input.dataset.id, rec);
    await render(el);
    remotePut(input.dataset.id, rec);
  };
  reader.readAsDataURL(file);
}

async function showViewer(id) {
  const file = (await getFile(id)) || (await remoteFetch(id));
  if (!file) return;
  const overlay = document.getElementById('detail-overlay');
  let content;
  if (file.type === 'application/pdf') {
    content = `<div class="viewer-pages"><p class="viewer-loading">Loading…</p></div>`;
  } else {
    content = `<img src="${file.data}" class="viewer-img" alt="${file.name}">`;
  }
  overlay.innerHTML = `
    <div class="viewer">
      <div class="viewer-header">
        <button class="detail-close">✕</button>
        <button class="btn-sm" id="brighten-btn">☀️ ${t('wallet.brighten')}</button>
      </div>
      ${content}
    </div>`;
  overlay.classList.remove('hidden');
  overlay.querySelector('.detail-close').addEventListener('click', () => overlay.classList.add('hidden'));
  overlay.querySelector('#brighten-btn')?.addEventListener('click', () => {
    overlay.querySelector('.viewer').classList.toggle('bright');
  });
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.classList.add('hidden'); });
  if (file.type === 'application/pdf') renderPdf(file.data, overlay.querySelector('.viewer-pages'));
}

// Render every page of a PDF to canvases. iOS shows only the first page of a
// PDF in an iframe, which hid the second passenger's ticket.
let pdfjsLoading = null;
function loadPdfjs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfjsLoading) {
    pdfjsLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = './vendor/pdfjs/pdf.min.js';
      s.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
        resolve(window.pdfjsLib);
      };
      s.onerror = () => { pdfjsLoading = null; reject(new Error('pdf.js failed to load')); };
      document.head.appendChild(s);
    });
  }
  return pdfjsLoading;
}

async function renderPdf(dataUrl, container) {
  try {
    const pdfjs = await loadPdfjs();
    const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    container.innerHTML = '';
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    const width = container.clientWidth || window.innerWidth;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: (width / base.width) * ratio });
      const canvas = document.createElement('canvas');
      canvas.className = 'viewer-page';
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      container.appendChild(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    }
  } catch {
    container.innerHTML = `<iframe src="${dataUrl}" class="viewer-frame"></iframe>`;
  }
}

export async function openTicket(ticketId) {
  const file = (await getFile(ticketId)) || (await remoteFetch(ticketId));
  if (file) showViewer(ticketId);
}
