// Template for js/config.js. Sync talks to the same-origin Pages Function at
// functions/api/state.js (Workers KV, protected by Cloudflare Access).
// Leave endpoint empty to disable sync.
window.BARCA_CONFIG = {
  endpoint: '/api/state'
};
