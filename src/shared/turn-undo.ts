// What undoing Pi's own edits in one turn carries between the host that owns the files and the
// clients that show them.

import { z } from 'zod'
import { TURN_CHANGES_WRITER_KINDS, type TurnChangesWriter } from './turn-changes-review'
import { TurnUndoReasonSchema, type TurnUndoReason } from './turn-undo-card'
import { openEnum } from './zod-salvage'

export type TurnUndoPreviewFile = {
  path: string
  outcome: 'undo' | 'left-alone'
  reason?: TurnUndoReason
  /** Pi made the file, so undoing removes it. */
  created?: boolean
  /** The file holds more than Pi left in it, and that stays. */
  keepsLaterEdits?: boolean
}

const TURN_UNDO_REFUSALS = [
  'changed',
  'busy',
  'gone',
  'unavailable',
  'too-slow',
  'write-failed',
  'interrupted',
  'unrecognized'
] as const
/** `changed`: not what the preview showed. `too-slow`: working it out outlasted the time the windows
 *  hold their saves. `unrecognized`: a reason from a newer host. */
export type TurnUndoRefusal = (typeof TURN_UNDO_REFUSALS)[number]

const Refusal = openEnum(TURN_UNDO_REFUSALS, 'unrecognized')

export type TurnUndoPreview =
  | {
      ok: true
      /** Names exactly what was shown; null when no file can be undone. */
      previewId: string | null
      files: TurnUndoPreviewFile[]
      /** Others working in the workspace now. */
      otherWriters: TurnChangesWriter[]
    }
  | { ok: false; reason: TurnUndoRefusal }

export const TurnUndoPreviewSchema: z.ZodType<TurnUndoPreview> = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    previewId: z.string().nullable(),
    files: z.array(
      z.object({
        path: z.string(),
        outcome: openEnum(['undo', 'left-alone'], 'left-alone'),
        reason: TurnUndoReasonSchema,
        created: z.boolean().optional(),
        keepsLaterEdits: z.boolean().optional()
      })
    ),
    otherWriters: z.array(
      z.object({ kind: openEnum(TURN_CHANGES_WRITER_KINDS, 'terminal-agent'), name: z.string() })
    )
  }),
  z.object({ ok: z.literal(false), reason: Refusal })
])

export type TurnUndoOutcome = {
  path: string
  state: 'undone' | 'left-alone'
  reason?: TurnUndoReason
}

export type TurnUndoResult =
  | { ok: true; files: TurnUndoOutcome[] }
  | {
      /** Every file is as it was, except those in `differs`. */
      ok: false
      reason: TurnUndoRefusal
      /** The file that couldn't be written. */
      path?: string
      /** Files someone changed meanwhile, so Quirky couldn't put them back. */
      differs?: string[]
    }

const OutcomeSchema: z.ZodType<TurnUndoOutcome> = z.object({
  path: z.string(),
  state: openEnum(['undone', 'left-alone'], 'left-alone'),
  reason: TurnUndoReasonSchema
})
export const TurnUndoOutcomesSchema = z.array(OutcomeSchema)

export const TurnUndoResultSchema: z.ZodType<TurnUndoResult> = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), files: TurnUndoOutcomesSchema }),
  z.object({
    ok: z.literal(false),
    reason: Refusal,
    path: z.string().optional(),
    differs: z.array(z.string()).optional()
  })
])
