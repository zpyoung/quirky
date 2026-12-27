// The words for candidate checkpoints: what each role means, why the host refused, and what a
// restore did. Host reasons pass through untouched; only the closed refusal list is worded here.

import { translate } from '@/i18n/i18n'
import type {
  PiCandidateRefusal,
  PiCandidateRole
} from '../../../../../shared/pi-candidate-checkpoint'
import type { StructuredAgentSessionCandidateRestoreReply } from '@/runtime/structured-agent-session-candidate-checkpoint-client'

export function candidateRoleWords(role: PiCandidateRole): string {
  switch (role) {
    case 'baseline':
      return translate('components.chat.candidates.baseline', 'Baseline')
    case 'current':
      return translate('components.chat.candidates.current', 'Current')
    case 'best':
      return translate('components.chat.candidates.best', 'Best verified')
  }
}

/** Why the host would not do what was asked, in words a person can act on. */
export function candidateRefusalWords(
  reason: PiCandidateRefusal | 'failed' | 'unconfirmed'
): string {
  switch (reason) {
    case 'gone':
      return translate(
        'components.chat.candidates.gone',
        'That candidate is gone. It may have been let go, or the files it pinned are no longer kept.'
      )
    case 'view-only':
      return translate(
        'components.chat.candidates.viewOnly',
        'This workspace cannot be restored from a candidate. Its files stay as they are.'
      )
    case 'busy':
      return translate(
        'components.chat.candidates.busy',
        'The chat is still working. Wait for the turn to end, then try again.'
      )
    case 'changed':
      return translate(
        'components.chat.candidates.changed',
        'The files changed since the preview. Preview again before restoring.'
      )
    case 'unsaved':
      return translate(
        'components.chat.candidates.unsaved',
        'An editor holds changes nobody saved. Save or discard them, then preview again.'
      )
    case 'unavailable':
      return translate(
        'components.chat.candidates.unavailable',
        'The host could not do that just now. Nothing was changed.'
      )
    case 'write-failed':
      return translate(
        'components.chat.candidates.writeFailed',
        'Writing the files failed, and every file is back as it was. Try again.'
      )
    case 'interrupted':
      return translate(
        'components.chat.candidates.interrupted',
        'The restore was interrupted. The host puts the files back before it answers again.'
      )
    case 'failed':
      return translate(
        'components.chat.candidates.failed',
        'Nothing was sent to the host. Check the connection and try again.'
      )
    case 'unconfirmed':
      return translate(
        'components.chat.candidates.unconfirmed',
        'The request left, but the answer was lost. Reopening this list shows what the host recorded.'
      )
    case 'stale-objective':
      return translate(
        'components.chat.candidates.staleObjective',
        'That candidate belongs to an earlier objective. It stays browsable and copyable, but it cannot be restored or marked best verified under this objective.'
      )
    case 'unrecognized':
      return translate(
        'components.chat.candidates.unrecognized',
        'This host refused in a way this version does not know. Nothing was changed.'
      )
  }
}

/** What a restore did, file by file counts only: the detail stays in the restore record. */
export function candidateRestoreWords(reply: StructuredAgentSessionCandidateRestoreReply): string {
  if (!reply.ok) {
    return candidateRefusalWords(reply.reason)
  }
  const restored = reply.files.filter((file) => file.state === 'restored').length
  const leftAlone = reply.files.length - restored
  return leftAlone === 0
    ? translate('components.chat.candidates.restoredAll', 'Restored {{count}} files.', {
        count: restored
      })
    : translate(
        'components.chat.candidates.restoredSome',
        'Restored {{restored}} files and left {{left}} as they were.',
        { restored, left: leftAlone }
      )
}
