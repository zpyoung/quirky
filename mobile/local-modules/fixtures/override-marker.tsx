// Stand-in for mobile/src/transport/mobile-connection-path-label.ts; ci-export-proof.mjs swaps the
// placeholder for a unique marker before copying this file over that module.
const OVERRIDE_MARKER = '__QUIRKY_OVERRIDE_MARKER__'

export function mobileConnectionPathLabel(path: 'lan' | 'tailscale'): string {
  return `${OVERRIDE_MARKER}:${path}`
}
