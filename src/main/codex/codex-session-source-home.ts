import type { GlobalSettings } from '../../shared/global-settings-types'

/**
 * Resolves the user-configured Codex *session history* source home, if any.
 *
 * Why: Quirky relocates CODEX_HOME to a managed home, then bridges history from
 * the user's real Codex home so /resume finds it. That source defaults to
 * ~/.codex, but users who run Codex with a custom CODEX_HOME need to point
 * history discovery at that folder. This override affects history only; auth,
 * config, and hooks continue to read from ~/.codex.
 */

/** Host override; returns undefined to keep the default ~/.codex source. */
export function resolveHostCodexSessionSourceHome(
  settings: Pick<GlobalSettings, 'codexSessionSourceHome'>
): string | undefined {
  return normalizeSourceHome(settings.codexSessionSourceHome?.host)
}

function normalizeSourceHome(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}
