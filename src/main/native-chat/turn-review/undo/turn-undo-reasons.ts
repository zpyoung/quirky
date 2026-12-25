import type { FileOutcomeReason } from '../../../../shared/turn-changes-review'
import type { TurnUndoReason } from '../../../../shared/turn-undo-card'
import type { EditReplay } from '../../../pi/harness-bridge/edit-replay'
import type { EditVersionReason } from '../../../pi/harness-bridge/edit-versions'

const UNPROVEN: Readonly<Record<EditVersionReason, TurnUndoReason>> = {
  'outside-workspace': 'outside-workspace',
  'too-large': 'too-large',
  'not-text': 'not-text',
  withheld: 'may-hold-secrets',
  unreadable: 'unreadable',
  'no-version': 'not-saved',
  'not-stored': 'not-saved',
  unexplained: 'not-proven',
  unwatched: 'not-proven',
  'unclear-request': 'not-proven',
  'other-writer': 'other-writer'
}

export const unprovenReason = (reason: EditVersionReason): TurnUndoReason => UNPROVEN[reason]

export function preventedReason({
  reason,
  because
}: Extract<EditReplay, { state: 'prevented' }>): TurnUndoReason {
  switch (reason) {
    case 'not-captured':
      return 'not-saved'
    case 'uncertain-writer':
      return because ? unprovenReason(because) : 'not-proven'
    case 'unsaved-text':
      return 'unsaved-overlap'
    case 'expired':
    case 'workspace-changed':
    case 'unreadable':
      return reason
  }
}

/** Why a file whose edits are proven still can't be taken back. */
export function movedOnReason(
  reason: FileOutcomeReason | undefined,
  file: { created: boolean; isMissing: boolean }
): TurnUndoReason {
  switch (reason) {
    case 'changed-since':
      return file.isMissing || !file.created ? 'missing' : 'created-changed'
    case 'overlap':
    case 'unsaved-overlap':
    case 'window-silent':
    case 'combined-diff-unsaved':
      return reason
    case 'path-taken':
    case 'unsupported':
    case undefined:
      return 'unsupported'
  }
}
