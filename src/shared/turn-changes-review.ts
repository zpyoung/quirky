// What a `pi-bolt` turn's review and revert carry between the host that owns the files and the
// clients that show them.

import { z } from 'zod'
import { TurnUndoCardSchema, type TurnUndoCard } from './turn-undo-card'
import { openEnum } from './zod-salvage'

export const TURN_CHANGES_VIEW_ONLY_REASONS = [
  'snapshot-late',
  'agent-started',
  'not-git',
  'snapshot-failed',
  'expired'
] as const
export type TurnChangesViewOnlyReason = (typeof TURN_CHANGES_VIEW_ONLY_REASONS)[number]

export const TURN_CHANGES_WRITER_KINDS = ['chat', 'terminal-agent', 'editor-save'] as const
export type TurnChangesWriterKind = (typeof TURN_CHANGES_WRITER_KINDS)[number]

/** Someone else known to be active in the workspace during the turn. */
export type TurnChangesWriter = { kind: TurnChangesWriterKind; name: string }

export type TurnChangesReview = {
  /** Why the turn can only be viewed; absent when it can be reverted. */
  viewOnly?: TurnChangesViewOnlyReason
  /** A command ran, so changes may be missing from the list when viewOnly is 'not-git'. */
  commandRan: boolean
  /** Names of others known to be active during the turn. */
  otherWriters: TurnChangesWriter[]
  /** Hunk ids and created files already reverted. */
  reverted: string[]
  /** The turn's own list is empty: only Undo knows these files, as with ones git ignores. No check
   *  judges them. */
  unlisted?: true
  /** What Pi's own edit tools changed; absent from an older host, and when they changed nothing. */
  undo?: TurnUndoCard
}

export const TurnChangesReviewSchema: z.ZodType<TurnChangesReview> = z.object({
  // Any value this build cannot name must stay present, because absent means revertible.
  viewOnly: z.enum(TURN_CHANGES_VIEW_ONLY_REASONS).catch('snapshot-failed').optional(),
  commandRan: z.boolean(),
  otherWriters: z.array(
    z.object({
      kind: openEnum(TURN_CHANGES_WRITER_KINDS, 'terminal-agent'),
      name: z.string()
    })
  ),
  reverted: z.array(z.string()),
  unlisted: z.literal(true).optional().catch(undefined),
  // One this build can't read costs Undo, never the rest of the review.
  undo: TurnUndoCardSchema.optional().catch(undefined)
})

/** The review of a `turn-changes` item's `review` member, or undefined when there is none to trust.
 *  Read through this: a journal body is checked for admission but handed on as it was written. */
export function readTurnChangesReview(value: unknown): TurnChangesReview | undefined {
  return TurnChangesReviewSchema.safeParse(value).data
}

/** Whether a turn's own list names files. Ones only Undo knows are in no snapshot or check. */
export function listsTurnFiles({
  files,
  review
}: {
  files: readonly unknown[]
  review?: Pick<TurnChangesReview, 'unlisted'> | undefined
}): boolean {
  return files.length > 0 && !review?.unlisted
}

/** Whether any of the turn's changes were taken back, line by line or by Undo. */
export function hasRevertedChanges({
  reverted,
  undo
}: Pick<TurnChangesReview, 'reverted' | 'undo'>): boolean {
  // `reverted` leaves out an undone file that something else changed too.
  return reverted.length > 0 || undo?.files.some(({ state }) => state === 'undone') === true
}

export const TURN_REVERT_MAX_TARGETS = 200
export const TURN_REVERT_MAX_HUNK_IDS = 500
export const TURN_REVERT_MAX_PATH_LENGTH = 4096

export type TurnRevertTarget =
  | { kind: 'hunks'; path: string; hunkIds: string[] }
  | { kind: 'delete-created'; path: string }
  | { kind: 'restore-path'; path: string }

const TargetPath = z.string().min(1).max(TURN_REVERT_MAX_PATH_LENGTH)
const HunkId = z.string().regex(/^[0-9a-f]{16}$/)

export const TurnRevertTargetSchema: z.ZodType<TurnRevertTarget> = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('hunks'),
      path: TargetPath,
      hunkIds: z.array(HunkId).min(1).max(TURN_REVERT_MAX_HUNK_IDS)
    })
    .strict(),
  z.object({ kind: z.literal('delete-created'), path: TargetPath }).strict(),
  z.object({ kind: z.literal('restore-path'), path: TargetPath }).strict()
])

export const FILE_OUTCOME_STATES = ['reverted', 'left-alone'] as const
export type FileOutcomeState = (typeof FILE_OUTCOME_STATES)[number]

export const FILE_OUTCOME_REASONS = [
  'overlap',
  'unsaved-overlap',
  'window-silent',
  'combined-diff-unsaved',
  'changed-since',
  'path-taken',
  'unsupported'
] as const
export type FileOutcomeReason = (typeof FILE_OUTCOME_REASONS)[number]

/** The host's cap on `FileOutcome.current`. */
export const FILE_OUTCOME_CURRENT_MAX_BYTES = 16 * 1024

export type FileOutcome = {
  path: string
  state: FileOutcomeState
  reason?: FileOutcomeReason
  /** The present text around an overlap. */
  current?: string
}

export const FileOutcomeSchema: z.ZodType<FileOutcome> = z.object({
  path: z.string(),
  state: openEnum(FILE_OUTCOME_STATES, 'left-alone'),
  reason: openEnum(FILE_OUTCOME_REASONS, undefined).optional(),
  current: z.string().optional()
})

/** `unrecognized` is how a client reads a reason from a newer host. */
export const TURN_REVERT_REFUSAL_REASONS = [
  'gone',
  'view-only',
  'busy',
  'write-failed',
  'unrecognized'
] as const
export type TurnRevertRefusalReason = (typeof TURN_REVERT_REFUSAL_REASONS)[number]

export type TurnRevertResult =
  | { ok: true; files: FileOutcome[] }
  | {
      ok: false
      reason: TurnRevertRefusalReason
      /** Files a failed write left different from what they held before. */
      differs?: string[]
    }

export const TurnRevertResultSchema: z.ZodType<TurnRevertResult> = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), files: z.array(FileOutcomeSchema) }),
  z.object({
    ok: z.literal(false),
    reason: openEnum(TURN_REVERT_REFUSAL_REASONS, 'unrecognized'),
    differs: z.array(z.string()).optional()
  })
])

/** How a revert reads the text clients have not saved, and hands back what it should become. */
export type UnsavedTextGateway = {
  collect(
    input: { workspaceId: string; paths: string[] },
    signal?: AbortSignal
  ): Promise<{
    texts: { clientId: string; path: string; text: string }[]
    /** Requested paths the revert must leave alone because no window could vouch for them. */
    silentPaths: string[]
    /** Requested paths to leave alone because a combined diff holds unsaved edits; never also in
     *  `silentPaths`. */
    combinedDiffPaths: string[]
    /**
     * `writes` is what the revert put on disk, under the requested paths. A window takes a file as
     * its own saved version only while disk still holds exactly `after`.
     */
    release(
      updates: { clientId: string; path: string; expected: string; text: string }[],
      writes: {
        path: string
        /** Signatures of the bytes the revert replaced and wrote; null where there was no file. */
        before: { sha256: string; textSignature: string } | null
        after: { sha256: string; textSignature: string } | null
      }[]
    ): Promise<void>
  }>
}
