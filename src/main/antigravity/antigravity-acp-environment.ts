// The environment every Antigravity ACP server Quirky starts runs under: a chat's, and the one
// Install starts to check its download.

import { ANTIGRAVITY_BROWSER_COMMAND } from './antigravity-browser-helper'

// Applied after the scrub: the server's sign-in stays in its own folder's file rather than the
// keychain slot every server on the machine shares, its browser is Quirky's helper that prints the
// sign-in link, and its Python output is not held back in a buffer.
export const ANTIGRAVITY_ACP_ENV = {
  AGY_ACP_FORCE_FILE_STORAGE: '1',
  BROWSER: ANTIGRAVITY_BROWSER_COMMAND,
  PYTHONUNBUFFERED: '1'
}

/** Drops what would sign the server in some other way or run another harness than its own. */
export function scrubAntigravityAcpEnvironment(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv
): string[] {
  const removed = [...new Set([...Object.keys(env), ...Object.keys(inherited)])].filter(
    (key) =>
      !Object.hasOwn(ANTIGRAVITY_ACP_ENV, key) &&
      ((key.startsWith('GEMINI_') && key !== 'GEMINI_HOME') ||
        key === 'ANTIGRAVITY_HARNESS_PATH' ||
        key.startsWith('CLOUDSDK_') ||
        key.startsWith('GCLOUD_') ||
        key.startsWith('GOOGLE_') ||
        key.startsWith('AGY_'))
  )
  for (const key of removed) {
    delete env[key]
  }
  return removed
}
