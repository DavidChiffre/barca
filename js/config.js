// Cross-device sync config. The app is hosted on Cloudflare Pages behind
// Cloudflare Access; sync goes to the same-origin Pages Function in
// functions/api/state.js, which stores state in Workers KV.
window.BARCA_CONFIG = {
  endpoint: '/api/state',
  filesEndpoint: '/api/files'
};
