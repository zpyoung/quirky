export const EXTENSION_WORKER_SCHEME = 'quirky-extension-api'
export const EXTENSION_WORKER_CALL = `${EXTENSION_WORKER_SCHEME}://api/call`
export const WORKER_EVENT_PROOF_PREFIX = 'quirky-extension-worker-proof:'

export const EXTENSION_WORKER_CUSTOM_SCHEME: Electron.CustomScheme = {
  scheme: EXTENSION_WORKER_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    // Without this, Electron does not route fetches from a Chromium service worker.
    allowServiceWorkers: true
  }
}
