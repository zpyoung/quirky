import type {
  PiCandidateObjectiveView,
  PiCandidateRefusal,
  PiCandidateRole
} from '../../../../src/shared/pi-candidate-checkpoint'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobileCandidateOutcome } from './use-mobile-candidate-checkpoints'

export function mobileCandidateRoleWords(translate: Translate, role: PiCandidateRole): string {
  switch (role) {
    case 'baseline':
      return translate('components.chat.candidates.baseline', 'Baseline')
    case 'current':
      return translate('components.chat.candidates.current', 'Current')
    case 'best':
      return translate('components.chat.candidates.best', 'Best verified')
  }
}

export function mobileCandidateRefusalWords(
  translate: Translate,
  reason: PiCandidateRefusal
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

/** What the last ask came to, in the phone's words. */
export function mobileCandidateOutcomeWords(
  translate: Translate,
  outcome: MobileCandidateOutcome
): string {
  switch (outcome.kind) {
    case 'refusal':
      return mobileCandidateRefusalWords(translate, outcome.reason)
    case 'recorded':
      return translate('components.chat.candidates.recorded', 'Recorded as candidate {{seq}}.', {
        seq: outcome.seq
      })
    case 'promoted':
      return translate(
        'components.chat.candidates.promoted',
        'Candidate {{seq}} is the best verified one now.',
        { seq: outcome.seq }
      )
    case 'restored':
      return outcome.leftAlone === 0
        ? translate('components.chat.candidates.restoredAll', 'Restored {{count}} files.', {
            count: outcome.restored
          })
        : translate(
            'components.chat.candidates.restoredSome',
            'Restored {{restored}} files and left {{left}} as they were.',
            { restored: outcome.restored, left: outcome.leftAlone }
          )
    case 'exported':
      return translate('components.chat.candidates.exported', 'Copy made at {{path}}.', {
        path: outcome.path
      })
    case 'objective':
      return translate(
        'components.chat.candidates.objectiveStarted',
        'New objective started. Earlier candidates stay under the previous objective.'
      )
    case 'cleaned':
      return translate('components.chat.candidates.cleaned', 'That copy is gone.')
    case 'dirty':
      return translate(
        'components.chat.candidates.dirtyExport',
        'That copy holds new or changed files, so it stays. Remove those files yourself, then clean up again.'
      )
  }
}

/** The display name of one objective revision, in the sheet's own words. */
export function mobileCandidateObjectiveName(
  translate: Translate,
  objective: PiCandidateObjectiveView
): string {
  return (
    objective.label ??
    (objective.seq === 0
      ? translate('components.chat.candidates.initialObjective', 'Initial objective')
      : translate('components.chat.candidates.objectiveNumber', 'Objective {{seq}}', {
          seq: objective.seq
        }))
  )
}
