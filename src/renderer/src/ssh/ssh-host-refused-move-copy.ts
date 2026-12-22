import { translate } from '@/i18n/i18n'
import type { SshHostServerStatusLine } from './ssh-host-server-status-copy'

// A refusal can list every blocking tab; the whole text stays behind "Details".
export const REFUSAL_INLINE_CHARS = 280

/** Names what refuses the setup; main writes that reason, with the way out, in English. */
export function refusedLine(
  detail: string | undefined,
  inlineChars: number
): SshHostServerStatusLine {
  const reason = detail?.trim()
  if (!reason) {
    return {
      tone: 'destructive',
      text: translate(
        'auto.components.settings.sshHostServer.refusedBlocked',
        'Quirky isn’t set up on this host yet: something on the host stops the move.'
      )
    }
  }
  const inline = reason.length > inlineChars ? `${reason.slice(0, inlineChars).trimEnd()}…` : reason
  return {
    tone: 'destructive',
    text: translate(
      'auto.components.settings.sshHostServer.refusedBlockedReason',
      'Quirky isn’t set up on this host yet. {{reason}}',
      { reason: inline }
    ),
    detail: reason
  }
}
