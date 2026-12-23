import { getIntlLocale, translate } from '@/i18n/i18n'
import type {
  FileOutcome,
  TurnChangesViewOnlyReason,
  TurnChangesWriter,
  TurnRevertTarget
} from '../../../../../shared/turn-changes-review'
import type { StructuredAgentSessionTurnRevertReply } from '@/runtime/structured-agent-session-v1-chat-client'

/** `no-review`: the host gave the turn nothing to revert from. `old-host`: it cannot revert. */
export type TurnViewOnly = TurnChangesViewOnlyReason | 'no-review' | 'old-host'

export function goneWords(): string {
  return translate(
    'components.chat.turnChanges.gone',
    'These changes are no longer available. Quirky keeps them for a limited time.'
  )
}

export function viewOnlyWords(reason: TurnViewOnly, commandRan: boolean): string {
  switch (reason) {
    case 'expired':
      return goneWords()
    case 'snapshot-late':
      return translate(
        'components.chat.turnChanges.viewOnlySnapshotLate',
        "View only. Quirky's snapshot wasn't ready before Pi started, so this turn can't be reverted."
      )
    case 'agent-started':
      return translate(
        'components.chat.turnChanges.viewOnlyAgentStarted',
        'View only. Pi started this turn by itself, so Quirky has no snapshot from before it.'
      )
    case 'not-git':
      return commandRan
        ? translate(
            'components.chat.turnChanges.viewOnlyNotGitCommand',
            "View only. This folder isn't a Git repository. A command ran, and Quirky can't list what it changed."
          )
        : translate(
            'components.chat.turnChanges.viewOnlyNotGit',
            "View only. This folder isn't a Git repository, so Quirky can't revert these changes."
          )
    case 'snapshot-failed':
      return translate(
        'components.chat.turnChanges.viewOnlySnapshotFailed',
        "View only. Quirky couldn't take a snapshot of this turn."
      )
    case 'no-review':
      return translate(
        'components.chat.turnChanges.viewOnlyNoReview',
        "View only. Quirky can't revert changes from this turn."
      )
    case 'old-host':
      return translate(
        'components.chat.turnChanges.viewOnlyOldHost',
        'View only. The computer running this chat needs a newer Quirky to revert changes.'
      )
  }
}

export function selectionWords(count: number, commandRan: boolean): string {
  const picked =
    count === 0
      ? translate('components.chat.turnChanges.nothingSelected', 'Nothing is selected.')
      : count === 1
        ? translate('components.chat.turnChanges.oneSelected', '1 change selected.')
        : translate('components.chat.turnChanges.manySelected', '{{count}} changes selected.', {
            count
          })
  return commandRan
    ? `${picked} ${translate(
        'components.chat.turnChanges.commandRan',
        "A command ran, so Quirky can't tell who made these changes."
      )}`
    : picked
}

export function writerWords(writers: readonly TurnChangesWriter[]): string | null {
  const list = new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' })
  const names = (saved: boolean): string[] => [
    ...new Set(
      writers
        .filter((writer) => (writer.kind === 'editor-save') === saved)
        .map((writer) => writer.name)
    )
  ]
  const others = names(false)
  const saved = names(true)
  const values = { names: list.format(others), files: list.format(saved) }
  if (others.length === 0) {
    return saved.length === 0
      ? null
      : translate(
          'components.chat.turnChanges.youSaved',
          'You saved {{files}} in the editor during this turn.',
          values
        )
  }
  if (saved.length === 0) {
    return others.length === 1
      ? translate(
          'components.chat.turnChanges.otherWorking',
          '{{names}} was also working in this workspace during this turn.',
          values
        )
      : translate(
          'components.chat.turnChanges.othersWorking',
          '{{names}} were also working in this workspace during this turn.',
          values
        )
  }
  return others.length === 1
    ? translate(
        'components.chat.turnChanges.otherWorkingAndSaved',
        '{{names}} was also working in this workspace during this turn, and you saved {{files}} in the editor.',
        values
      )
    : translate(
        'components.chat.turnChanges.othersWorkingAndSaved',
        '{{names}} were also working in this workspace during this turn, and you saved {{files}} in the editor.',
        values
      )
}

function leftAloneWords(reason: FileOutcome['reason']): string {
  switch (reason) {
    case 'overlap':
      return translate(
        'components.chat.turnChanges.overlap',
        'not reverted. The lines changed again since this turn. The file still has the newer version.'
      )
    case 'unsaved-overlap':
      return translate(
        'components.chat.turnChanges.unsavedOverlap',
        'not reverted. You have unsaved edits on the same or neighboring lines. Save or discard them, then try again.'
      )
    case 'window-silent':
      return translate(
        'components.chat.turnChanges.windowSilent',
        "not reverted. A Quirky window with unsaved changes didn't answer, so the file was left alone."
      )
    case 'combined-diff-unsaved':
      return translate(
        'components.chat.turnChanges.combinedDiffUnsaved',
        'not reverted. You have unsaved edits in View all changes, here or in a workspace that shares this folder. Open it to save or discard them, then try again.'
      )
    case 'changed-since':
      return translate(
        'components.chat.turnChanges.changedSince',
        'not reverted. The file kept changing while Quirky worked. Try again.'
      )
    case 'path-taken':
      return translate(
        'components.chat.turnChanges.pathTaken',
        'not restored. Something else is already at the old path.'
      )
    case 'unsupported':
      return translate(
        'components.chat.turnChanges.unsupported',
        "not reverted. Quirky can't revert binary files, links, submodules or files over 5 MB."
      )
    case undefined:
      return translate(
        'components.chat.turnChanges.leftAlone',
        'not reverted. The file was left as it is.'
      )
  }
}

export function fileOutcomeWords(file: FileOutcome, target: TurnRevertTarget | undefined): string {
  if (file.state === 'left-alone') {
    return `${file.path}: ${leftAloneWords(file.reason)}`
  }
  const done =
    target?.kind === 'delete-created'
      ? translate('components.chat.turnChanges.deleted', 'deleted.')
      : target?.kind === 'restore-path'
        ? translate('components.chat.turnChanges.restored', 'restored.')
        : translate('components.chat.turnChanges.reverted', 'reverted.')
  return `${file.path}: ${done}`
}

const changeCount = (target: TurnRevertTarget): number =>
  target.kind === 'hunks' ? target.hunkIds.length : 1

export function outcomeCountWords(
  targets: readonly TurnRevertTarget[],
  files: readonly FileOutcome[]
): string {
  const reverted = new Set(
    files.filter((file) => file.state === 'reverted').map((file) => file.path)
  )
  const total = targets.reduce((sum, target) => sum + changeCount(target), 0)
  const count = targets
    .filter((target) => reverted.has(target.path))
    .reduce((sum, target) => sum + changeCount(target), 0)
  return `${progressWords(count, total)}.`
}

export function progressWords(reverted: number, total: number): string {
  return total === 1
    ? translate('components.chat.turnChanges.progressOne', '{{reverted}} of 1 change reverted', {
        reverted
      })
    : translate(
        'components.chat.turnChanges.progressMany',
        '{{reverted}} of {{total}} changes reverted',
        { reverted, total }
      )
}

export function allRevertedWords(total: number): string {
  return total === 1
    ? translate(
        'components.chat.turnChanges.allRevertedOne',
        'The change was reverted. Pi will be told with your next message.'
      )
    : translate(
        'components.chat.turnChanges.allRevertedMany',
        'All {{total}} changes were reverted. Pi will be told with your next message.',
        { total }
      )
}

export function refusalWords(
  reply: Extract<StructuredAgentSessionTurnRevertReply, { ok: false }>
): string {
  switch (reply.reason) {
    case 'gone':
      return translate(
        'components.chat.turnChanges.refusedGone',
        'Nothing was reverted. These changes are no longer available.'
      )
    case 'view-only':
      return translate(
        'components.chat.turnChanges.refusedViewOnly',
        'Nothing was reverted. This turn can only be viewed.'
      )
    case 'busy':
      return translate(
        'components.chat.turnChanges.refusedBusy',
        'Nothing was reverted. Pi is still working. Try again when it finishes.'
      )
    case 'write-failed':
      return 'differs' in reply && reply.differs?.length
        ? translate(
            'components.chat.turnChanges.refusedWriteDiffers',
            "A file couldn't be written, and Quirky couldn't put back everything. Check these files: {{files}}",
            { files: reply.differs.join(', ') }
          )
        : translate(
            'components.chat.turnChanges.refusedWrite',
            "Nothing was reverted. A file couldn't be written."
          )
    case 'unrecognized':
      return 'differs' in reply && reply.differs?.length
        ? translate(
            'components.chat.turnChanges.refusedUnrecognizedDiffers',
            "The computer running this chat didn't complete the revert, for a reason this Quirky doesn't know. Check these files: {{files}}",
            { files: reply.differs.join(', ') }
          )
        : translate(
            'components.chat.turnChanges.refusedUnrecognized',
            "The computer running this chat didn't complete the revert, for a reason this Quirky doesn't know. Check the files before you try again."
          )
    case 'failed':
      return translate('components.chat.turnChanges.refusedFailed', "Couldn't revert. Try again.")
    case 'unconfirmed':
      return translate(
        'components.chat.turnChanges.unconfirmed',
        "Quirky didn't hear back from the computer running this chat. Check the files before you try again."
      )
  }
}

export function hunkRangeWords(first: number, last: number): string {
  return first === last
    ? translate('components.chat.turnChanges.line', 'Line {{first}}', { first })
    : translate('components.chat.turnChanges.lines', 'Lines {{first}} to {{last}}', {
        first,
        last
      })
}

export function revertRangeWords(first: number, last: number, path: string): string {
  return first === last
    ? translate('components.chat.turnChanges.revertLine', 'Revert line {{first}} in {{path}}', {
        first,
        path
      })
    : translate(
        'components.chat.turnChanges.revertLines',
        'Revert lines {{first}} to {{last}} in {{path}}',
        { first, last, path }
      )
}
