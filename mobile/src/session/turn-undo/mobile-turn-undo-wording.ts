import type { TurnUndoPreviewFile } from '../../../../src/shared/turn-undo'
import type { TurnUndoReason } from '../../../../src/shared/turn-undo-card'
import type { ShownTurnUndo, TurnUndoStop } from '../../../../src/shared/turn-undo-flow'
import type { Translate } from '../../i18n/mobile-i18n'

/** More would push the buttons off a small screen. */
const FILES_NAMED = 6

/** Why Pi's edits stay in a file. */
export function mobileUndoReason(reason: TurnUndoReason | undefined, t: Translate): string {
  switch (reason) {
    case 'not-saved':
      return t('session.turnUndo.notSaved', "Quirky didn't save the earlier versions.")
    case 'expired':
      return t(
        'session.turnUndo.expired',
        'The saved versions are gone. Quirky keeps them for a limited time.'
      )
    case 'other-writer':
      return t(
        'session.turnUndo.otherWriter',
        'Something else changed the file while Pi was editing it.'
      )
    case 'outside-workspace':
      return t('session.turnUndo.outsideWorkspace', 'The file is outside this workspace.')
    case 'too-large':
    case 'not-text':
      return t(
        'session.turnUndo.notText',
        "The file is too large or isn't text, so Quirky saved no versions of it."
      )
    case 'may-hold-secrets':
      return t(
        'session.turnUndo.mayHoldSecrets',
        'The file may hold secrets, so Quirky saved no versions of it.'
      )
    case 'workspace-changed':
      return t(
        'session.turnUndo.workspaceChanged',
        'The workspace folder is no longer the one Pi edited.'
      )
    case 'overlap':
      return t(
        'session.turnUndo.overlap',
        'The same or neighboring lines changed again after Pi edited them.'
      )
    case 'created-changed':
      return t('session.turnUndo.createdChanged', 'Pi created the file, and it changed after that.')
    case 'missing':
      return t('session.turnUndo.missing', 'The file was moved or deleted since.')
    case 'already-gone':
      return t('session.turnUndo.alreadyGone', "Pi's edits are no longer in the file.")
    case 'unsaved-overlap':
    case 'combined-diff-unsaved':
      return t(
        'session.turnUndo.unsaved',
        'The file has unsaved changes on your Mac. Save or discard them there to undo this file too.'
      )
    case 'window-silent':
      return t(
        'session.turnUndo.windowSilent',
        "A Quirky window that may hold unsaved changes to the file didn't answer."
      )
    case 'unreadable':
    case 'unsupported':
      return t('session.turnUndo.unsupported', "Quirky can't change this file.")
    case 'not-proven':
    case undefined:
      return t(
        'session.turnUndo.notProven',
        "Quirky can't prove exactly what Pi changed in the file."
      )
  }
}

export function mobileUndoneWords(undone: number, total: number, t: Translate): string {
  if (undone < total) {
    return t(
      'session.turnUndo.doneSome',
      "Pi's edits are undone in {{undone}} of {{total}} files.",
      { undone, total }
    )
  }
  return undone === 1
    ? t('session.turnUndo.doneOne', "Pi's edits to 1 file are undone.")
    : t('session.turnUndo.doneMany', "Pi's edits to {{count}} files are undone.", {
        count: undone
      })
}

function confirmTitle(undoing: number, total: number, t: Translate): string {
  if (undoing === 0) {
    return t('session.turnUndo.nothingTitle', "Quirky can't undo these edits")
  }
  if (undoing < total) {
    return t('session.turnUndo.titleSome', "Undo Pi's edits to {{undoing}} of {{total}} files?", {
      undoing,
      total
    })
  }
  return undoing === 1
    ? t('session.turnUndo.titleOne', "Undo Pi's edits to 1 file?")
    : t('session.turnUndo.titleMany', "Undo Pi's edits to {{count}} files?", { count: undoing })
}

function fileWords(file: TurnUndoPreviewFile, t: Translate): string {
  if (file.outcome === 'left-alone') {
    const leftAlone = t('session.turnUndo.leftAlone', 'Will be left alone.')
    return `${file.path}\n${leftAlone} ${mobileUndoReason(file.reason, t)}`
  }
  if (file.created) {
    return `${file.path}\n${t('session.turnUndo.willRemove', 'Pi created this file. It will be removed.')}`
  }
  return file.keepsLaterEdits
    ? `${file.path}\n${t('session.turnUndo.keepsLater', 'Later changes to it will be kept.')}`
    : file.path
}

/** What an undo would do, with the files it leaves alone first so that a long list still says so. */
export function mobileUndoConfirmation(
  { files, otherWriters, previewId }: ShownTurnUndo,
  t: Translate
): { title: string; message: string } {
  const undoing = files.filter(({ outcome }) => outcome === 'undo')
  const leftAlone = files.filter(({ outcome }) => outcome === 'left-alone')
  const named = [...leftAlone, ...undoing].slice(0, FILES_NAMED).map((file) => fileWords(file, t))
  const unnamed = files.length - named.length
  const names = otherWriters.map(({ name }) => name).join(', ')
  const writers =
    otherWriters.length === 1
      ? t(
          'session.turnUndo.otherWorking',
          '{{names}} is working in this workspace and may change these files.',
          { names }
        )
      : t(
          'session.turnUndo.othersWorking',
          '{{names}} are working in this workspace and may change these files.',
          { names }
        )
  return {
    title: confirmTitle(undoing.length, files.length, t),
    message: [
      ...named,
      ...(unnamed > 0
        ? [t('session.turnUndo.moreFiles', 'And {{count}} more.', { count: unnamed })]
        : []),
      ...(previewId === null
        ? []
        : [
            ...(otherWriters.length > 0 ? [writers] : []),
            t('session.turnUndo.filesOnly', 'This only changes files. The chat stays as it is.')
          ])
    ].join('\n\n')
  }
}

export const mobileUndoBusyWords = (t: Translate): string =>
  t('session.turnUndo.busy', 'Pi is still working. Undo is available when it finishes.')

function stopReason(stop: TurnUndoStop, t: Translate): string {
  switch (stop.reason) {
    case 'busy':
      return mobileUndoBusyWords(t)
    case 'changed':
      return t(
        'session.turnUndo.changed',
        'Something changed since Quirky showed you this, so it left every file alone. Check again to see what Undo would do now.'
      )
    case 'gone':
      return t(
        'session.turnUndo.gone',
        'There is nothing left to undo in this turn. Quirky keeps saved versions for a limited time.'
      )
    case 'unavailable':
    case 'unrecognized':
      return t(
        'session.turnUndo.unavailable',
        "Quirky can't undo files in this chat right now. No file was changed."
      )
    case 'too-slow':
      return t(
        'session.turnUndo.tooSlow',
        'Quirky needed too long to work this out, so it left every file alone. Undo the files one at a time on your Mac instead.'
      )
    case 'interrupted':
      return t(
        'session.turnUndo.interrupted',
        'Quirky stopped before it finished, so it put the files back.'
      )
    case 'write-failed':
      return stop.path === undefined
        ? t(
            'session.turnUndo.writeFailed',
            "Quirky couldn't write a file, so it put the others back."
          )
        : t(
            'session.turnUndo.writeFailedFile',
            "Quirky couldn't write {{file}}, so it put the others back.",
            { file: stop.path }
          )
    case 'failed':
      return t('session.turnUndo.failed', "Your Mac didn't take the request. No file was changed.")
    case 'unconfirmed':
      return t(
        'session.turnUndo.unconfirmed',
        "Your Mac didn't say how it ended. Check again: Quirky never undoes the same edits twice."
      )
  }
}

/** Why an undo or its preview stopped, and what now holds for the files. */
export function mobileUndoStop(
  stop: TurnUndoStop,
  t: Translate
): { title: string; message: string } {
  const differs = 'differs' in stop ? (stop.differs ?? []) : []
  return {
    title:
      stop.reason === 'unconfirmed'
        ? t('session.turnUndo.unconfirmedTitle', "Quirky can't tell what was undone")
        : t('session.turnUndo.stoppedTitle', 'Nothing was undone'),
    message: [
      stopReason(stop, t),
      ...(differs.length > 0
        ? [
            t(
              'session.turnUndo.differs',
              'These files changed meanwhile, so Quirky left them as they are: {{files}}',
              { files: differs.join(', ') }
            )
          ]
        : [])
    ].join('\n\n')
  }
}
