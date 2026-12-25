import { getIntlLocale, translate } from '@/i18n/i18n'
import type { TurnUndoReason } from '../../../../../shared/turn-undo-card'
import type { TurnUndoStop } from '../../../../../shared/turn-undo-flow'

/** Why Pi's edits stay in a file. */
export function undoReasonWords(reason: TurnUndoReason | undefined): string {
  switch (reason) {
    case 'not-saved':
      return translate(
        'components.chat.turnUndo.notSaved',
        "Quirky didn't save the earlier versions."
      )
    case 'expired':
      return translate(
        'components.chat.turnUndo.expired',
        'The saved versions are gone. Quirky keeps them for a limited time.'
      )
    case 'other-writer':
      return translate(
        'components.chat.turnUndo.otherWriter',
        'Something else changed the file while Pi was editing it.'
      )
    case 'outside-workspace':
      return translate(
        'components.chat.turnUndo.outsideWorkspace',
        'The file is outside this workspace.'
      )
    case 'too-large':
    case 'not-text':
      return translate(
        'components.chat.turnUndo.notText',
        "The file is too large or isn't text, so Quirky saved no versions of it."
      )
    case 'may-hold-secrets':
      return translate(
        'components.chat.turnUndo.mayHoldSecrets',
        'The file may hold secrets, so Quirky saved no versions of it.'
      )
    case 'workspace-changed':
      return translate(
        'components.chat.turnUndo.workspaceChanged',
        'The workspace folder is no longer the one Pi edited.'
      )
    case 'overlap':
      return translate(
        'components.chat.turnUndo.overlap',
        'The same or neighboring lines changed again after Pi edited them.'
      )
    case 'created-changed':
      return translate(
        'components.chat.turnUndo.createdChanged',
        'Pi created the file, and it changed after that.'
      )
    case 'missing':
      return translate('components.chat.turnUndo.missing', 'The file was moved or deleted since.')
    case 'already-gone':
      return translate(
        'components.chat.turnUndo.alreadyGone',
        "Pi's edits are no longer in the file."
      )
    case 'unsaved-overlap':
      return translate(
        'components.chat.turnUndo.unsavedOverlap',
        'The file has unsaved changes on the same lines. Save or discard them to undo this file too.'
      )
    case 'combined-diff-unsaved':
      return translate(
        'components.chat.turnUndo.combinedDiffUnsaved',
        'The file has unsaved changes in View all changes. Save or discard them to undo this file too.'
      )
    case 'window-silent':
      return translate(
        'components.chat.turnUndo.windowSilent',
        "A Quirky window that may hold unsaved changes to the file didn't answer."
      )
    case 'unreadable':
    case 'unsupported':
      return translate('components.chat.turnUndo.unsupported', "Quirky can't change this file.")
    case 'not-proven':
    case undefined:
      return translate(
        'components.chat.turnUndo.notProven',
        "Quirky can't prove exactly what Pi changed in the file."
      )
  }
}

export const undoWords = (): string => translate('components.chat.turnUndo.undo', 'Undo')

export function undoTitleWords(undoing: number, total: number): string {
  if (undoing === 0) {
    return translate('components.chat.turnUndo.nothingTitle', "Quirky can't undo these edits")
  }
  if (undoing < total) {
    return translate(
      'components.chat.turnUndo.titleSome',
      "Undo Pi's edits to {{undoing}} of {{total}} files?",
      { undoing, total }
    )
  }
  return undoing === 1
    ? translate('components.chat.turnUndo.titleOne', "Undo Pi's edits to 1 file?")
    : translate('components.chat.turnUndo.titleMany', "Undo Pi's edits to {{count}} files?", {
        count: undoing
      })
}

export function undoneWords(undone: number, total: number): string {
  if (undone < total) {
    return translate(
      'components.chat.turnUndo.doneSome',
      "Pi's edits are undone in {{undone}} of {{total}} files.",
      { undone, total }
    )
  }
  return undone === 1
    ? translate('components.chat.turnUndo.doneOne', "Pi's edits to 1 file are undone.")
    : translate('components.chat.turnUndo.doneMany', "Pi's edits to {{count}} files are undone.", {
        count: undone
      })
}

export function undoWriterWords(names: readonly string[]): string {
  const values = {
    names: new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' }).format(names)
  }
  return names.length === 1
    ? translate(
        'components.chat.turnUndo.otherWorking',
        '{{names}} is working in this workspace and may change these files.',
        values
      )
    : translate(
        'components.chat.turnUndo.othersWorking',
        '{{names}} are working in this workspace and may change these files.',
        values
      )
}

export function undoStopTitle({ reason }: TurnUndoStop): string {
  return reason === 'unconfirmed'
    ? translate('components.chat.turnUndo.unconfirmedTitle', "Quirky can't tell what was undone")
    : translate('components.chat.turnUndo.stoppedTitle', 'Nothing was undone')
}

/** Why an undo or its preview stopped, and what now holds for the files. */
export function undoStopWords(stop: TurnUndoStop): string {
  switch (stop.reason) {
    case 'busy':
      return translate(
        'components.chat.turnUndo.busy',
        'Pi is still working. Undo is available when it finishes.'
      )
    case 'changed':
      return translate(
        'components.chat.turnUndo.changed',
        'Something changed since Quirky showed you this, so it left every file alone. Check again to see what Undo would do now.'
      )
    case 'gone':
      return translate(
        'components.chat.turnUndo.gone',
        'There is nothing left to undo in this turn. Quirky keeps saved versions for a limited time.'
      )
    case 'unavailable':
    case 'unrecognized':
      return translate(
        'components.chat.turnUndo.unavailable',
        "Quirky can't undo files in this chat right now. No file was changed."
      )
    case 'too-slow':
      return translate(
        'components.chat.turnUndo.tooSlow',
        'Quirky needed too long to work this out, so it left every file alone. Undo the files one at a time instead.'
      )
    case 'interrupted':
      return translate(
        'components.chat.turnUndo.interrupted',
        'Quirky stopped before it finished, so it put the files back.'
      )
    case 'write-failed':
      return stop.path === undefined
        ? translate(
            'components.chat.turnUndo.writeFailed',
            "Quirky couldn't write a file, so it put the others back."
          )
        : translate(
            'components.chat.turnUndo.writeFailedFile',
            "Quirky couldn't write {{file}}, so it put the others back.",
            { file: stop.path }
          )
    case 'failed':
      return translate(
        'components.chat.turnUndo.failed',
        "The computer running this chat didn't take the request. No file was changed."
      )
    case 'unconfirmed':
      return translate(
        'components.chat.turnUndo.unconfirmed',
        "The computer running this chat didn't say how it ended. Check again: Quirky never undoes the same edits twice."
      )
  }
}

export const undoDiffersWords = (files: readonly string[]): string =>
  translate(
    'components.chat.turnUndo.differs',
    'These files changed meanwhile, so Quirky left them as they are: {{files}}',
    { files: new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' }).format(files) }
  )
