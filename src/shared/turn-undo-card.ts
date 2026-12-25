// What a turn's card records about undoing Pi's own edits. Apart from `turn-undo.ts`, which needs the
// card's own types.

import { z } from 'zod'
import type { TurnChangesFile } from './agent-session-journal-v1-items'
import { openEnum } from './zod-salvage'

const TURN_UNDO_REASONS = [
  // Quirky can't prove what Pi wrote.
  'not-saved',
  'expired',
  'other-writer',
  'not-proven',
  'outside-workspace',
  'too-large',
  'not-text',
  'may-hold-secrets',
  'unreadable',
  'workspace-changed',
  // It can, but the file has moved on.
  'overlap',
  'created-changed',
  'missing',
  'already-gone',
  'unsaved-overlap',
  'combined-diff-unsaved',
  'window-silent',
  'unsupported'
] as const
/** Why Pi's edits stay in a file. */
export type TurnUndoReason = (typeof TURN_UNDO_REASONS)[number]

export const TurnUndoReasonSchema = openEnum(TURN_UNDO_REASONS, undefined).optional()

const TURN_UNDO_FILE_STATES = ['proven', 'unproven', 'undone', 'left-alone'] as const
type TurnUndoFileState = (typeof TURN_UNDO_FILE_STATES)[number]

/** One file Pi's edit tools changed, as its turn's card records it. */
export type TurnUndoCardFile = {
  path: string
  /** `left-alone`: an undo that took other files back kept this one. */
  state: TurnUndoFileState
  reason?: TurnUndoReason
  /** Something besides Pi's edit tools changed the file in the same turn. */
  alsoChanged?: boolean
}

export type TurnUndoCard = { files: TurnUndoCardFile[] }

export const TurnUndoCardSchema: z.ZodType<TurnUndoCard> = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      // A state from a newer host offers nothing here.
      state: openEnum(TURN_UNDO_FILE_STATES, 'unproven'),
      reason: TurnUndoReasonSchema,
      alsoChanged: z.boolean().optional()
    })
  )
})

export type TurnUndoRow = {
  file: TurnChangesFile
  /** Whether the turn's own list has the file; one that git ignores is only here. */
  isListed: boolean
  state: TurnUndoFileState
  reason?: TurnUndoReason
}

type TurnUndoRows = {
  /** What Pi's own edits did, which Undo can take back or already did. */
  pi: TurnUndoRow[]
  /** Everything else that changed, with why Undo has no part in it where Pi edited it too. */
  others: { file: TurnChangesFile; reason?: TurnUndoReason }[]
  /** Undo has something left to try. */
  isOpen: boolean
}

/** Splits a card into the two lists a person sees. A file that both changed is in both. `reverted`
 *  has the paths whose every change was already reverted some other way. */
export function turnUndoRows(
  files: readonly TurnChangesFile[],
  undo: TurnUndoCard,
  reverted: ReadonlySet<string>
): TurnUndoRows {
  const listed = new Map(files.map((file) => [file.path, file]))
  const byPath = new Map(undo.files.map((entry) => [entry.path, entry]))
  const fileOf = (path: string): TurnChangesFile => listed.get(path) ?? { path, status: 'modified' }
  const pi = undo.files
    .filter(({ state }) => state !== 'unproven')
    .map(({ path, state, reason }) => ({
      file: fileOf(path),
      isListed: listed.has(path),
      state,
      ...(reason ? { reason } : {})
    }))
  const unlisted = undo.files.filter(({ path, state }) => state === 'unproven' && !listed.has(path))
  const others = [...files, ...unlisted.map(({ path }) => fileOf(path))].flatMap((file) => {
    const entry = byPath.get(file.path)
    if (entry && entry.state !== 'unproven') {
      return entry.alsoChanged ? [{ file }] : []
    }
    return [{ file, ...(entry?.reason ? { reason: entry.reason } : {}) }]
  })
  return {
    pi,
    others,
    isOpen: pi.some(({ file, state }) => state !== 'undone' && !reverted.has(file.path))
  }
}
