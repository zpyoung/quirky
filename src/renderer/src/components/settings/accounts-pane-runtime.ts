import type { CodexSystemDefaultIdentity } from '../../../../shared/managed-account-types'
import { translate } from '@/i18n/i18n'

export function getHostRuntimeLabel(): string {
  return translate('auto.components.settings.AccountsPane.9baf45d071', 'This device')
}

// Why: the system-default row has no stored identity, so surface the real
// ~/.codex login live — the OAuth email when signed in, a clear custom-provider
// note for env-key logins, and the generic fallback when signed out.
export function getCodexSystemDefaultSubtitle(
  identity: CodexSystemDefaultIdentity | undefined,
  runtimeSentenceLabel: string
): string {
  if (identity?.authKind === 'oauth' && identity.email) {
    return identity.email
  }
  if (identity?.authKind === 'api-key') {
    return translate(
      'auto.components.settings.AccountsPane.codexSystemDefaultCustomProvider',
      'Custom provider — no usage tracked.'
    )
  }
  return translate(
    'auto.components.settings.AccountsPane.fcc4093fc1',
    'Use your current {{value0}} Codex login.',
    { value0: runtimeSentenceLabel }
  )
}

// Why: host runtime labels are standalone UI labels; interpolated prose needs sentence casing.
export function getRuntimeSentenceLabel(label: string): string {
  return `${label.charAt(0).toLocaleLowerCase()}${label.slice(1)}`
}

export function formatAccountTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}
