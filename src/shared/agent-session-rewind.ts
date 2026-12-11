import { z } from 'zod'
import {
  AgentJournalItemBodySchema,
  AgentJournalProducerLinkageFields,
  AgentJournalTurnScopeSchema
} from './agent-session-journal-schemas'
import { parseAgentJournalItemKey } from './agent-session-journal-item-key'
import type { AgentJournalCursor, AgentJournalRenderItem } from './agent-session-journal-types'
import type { AgentSessionMutationEnvelope } from './agent-session-wire'
import {
  AgentSessionRewindRedoOfferSchema,
  type AgentSessionRewindRedoBoundary
} from './agent-session-rewind-redo'

export const AGENT_SESSION_REWIND_REASONS = [
  'unsupported',
  'history-not-paginated',
  'busy',
  'stale-epoch',
  'invalid-target',
  'history-limit',
  'provider-refused',
  'proof-mismatch',
  'outcome-unknown',
  'checkpoint-unavailable',
  'workspace-busy',
  'git-index-locked',
  'file-restore-failed',
  'file-rollback-incomplete',
  'head-moved',
  'undo-unavailable'
] as const
export type AgentSessionRewindReason = (typeof AGENT_SESSION_REWIND_REASONS)[number]
export type AgentSessionRewindSupport =
  | { supported: true; portable?: true }
  | { supported: false; reason: AgentSessionRewindReason }
export type AgentSessionRewindCheckpointUnavailableReason =
  | 'no-checkpoint'
  | 'non-git'
  | 'checkpoint-unavailable'
  | 'workspace-busy'
  | 'capture-failed'
  | 'head-moved'
  | 'unsupported'

export type AgentSessionRewindCheckpointAvailability =
  | { canRestoreFiles: true }
  | { canRestoreFiles: false; reason: AgentSessionRewindCheckpointUnavailableReason }

/** A file restore, or the undo of one: refused reasons leave the files as they were, unless
 *  `rollbackIncomplete` says the raw backup kept on disk could not be put back. */
export type AgentSessionRewindFilesOutcome =
  | { ok: true }
  | { ok: false; reason: AgentSessionRewindReason; rollbackIncomplete?: boolean }

/** Puts back the workspace files the chat's latest file rewind replaced, from the snapshot taken
 *  just before it. */
export type AgentSessionUndoRewindFilesParams = { sessionId: string }

export type AgentSessionRewindParams = {
  envelope: AgentSessionMutationEnvelope
  itemId: string
  expectedEpoch: string
  /** Only sent to hosts advertising agent-session.rewind-files.v1. */
  restoreFiles?: boolean
  redoOf?: AgentSessionRewindRedoBoundary
}
/** The fields an `agentSession.rewind` names, as both its params and its payload fingerprint. A
 *  rewind that says nothing of files omits `restoreFiles`, so an older host reads it unchanged. */
export function agentSessionRewindFields(
  params: Pick<AgentSessionRewindParams, 'itemId' | 'expectedEpoch' | 'restoreFiles' | 'redoOf'>
): Omit<AgentSessionRewindParams, 'envelope'> {
  return {
    itemId: params.itemId,
    expectedEpoch: params.expectedEpoch,
    ...(params.restoreFiles !== undefined ? { restoreFiles: params.restoreFiles } : {}),
    ...(params.redoOf ? { redoOf: params.redoOf } : {})
  }
}
export type AgentSessionRewindResult = {
  itemId: string
  epoch: string
  sequence?: number
  /** Present when the rewind asked for its files; true means `agentSession.undoRewindFiles` can
   *  put back what the restore replaced. */
  filesRestored?: boolean
}

export type AgentSessionRewindFileScope = { workspaceId: string; directory: string }

export type AgentSessionRewindUndoParams = { sessionId: string } & (
  | { action: 'status' }
  | { action: 'restore'; operationId: string; fileRestoreDirectory?: string }
)

export const AgentSessionRewindUndoResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    operationId: z.string().min(1),
    redo: AgentSessionRewindRedoOfferSchema.optional()
  }),
  z.object({ ok: z.literal(false), reason: z.enum(AGENT_SESSION_REWIND_REASONS) })
])
type RewindUndoResult = z.infer<typeof AgentSessionRewindUndoResultSchema>
// Desktop status metadata stays outside the mobile result decoder.
export type AgentSessionRewindUndoResult = (
  | (Extract<RewindUndoResult, { ok: true }> & {
      /** Null explicitly means chat-only; omission does not prove that files are safe. */
      fileRestore?: AgentSessionRewindFileScope | null
    })
  | Extract<RewindUndoResult, { ok: false }>
) & { statusCursor?: AgentJournalCursor }

const Key = z.string().min(1).max(4096)
export const AgentSessionRewindRecordSchema = z.object({
  operationId: Key,
  callerKey: Key,
  itemId: Key,
  providerItemId: Key.optional(),
  expectedEpoch: Key,
  restoreFiles: z.boolean().optional(),
  filesRestored: z.boolean().optional(),
  contextClearOperationId: Key.optional(),
  contextClearSequence: z.number().int().positive().optional(),
  phase: z.enum(['prepared', 'provider-succeeded', 'completed', 'refused']),
  epoch: Key.optional(),
  sequence: z.number().int().nonnegative().optional(),
  /** Written by older builds only, as is `retained`: rewind now derives both from the journal. */
  hydrationVerified: z.boolean().optional(),
  // A provider that rewinds by forking: the session the chat continues in, copied from `sourceSessionId`
  // through `throughEntryId` (absent: nothing kept). Older records defer the copy to launch.
  providerFork: z
    .object({
      sessionId: Key,
      sourceSessionId: Key,
      throughEntryId: Key.optional(),
      materialized: z.boolean().optional(),
      resumeCursor: Key.optional(),
      // The chat's session when it was rewound; a later head means the fork no longer applies.
      replacesSessionId: Key
    })
    .optional(),
  reason: z.string().min(1).max(512).optional(),
  retained: z
    .array(
      z.object({
        itemId: Key.refine((key) => parseAgentJournalItemKey(key) !== null),
        body: AgentJournalItemBodySchema,
        observedAt: z.number().finite(),
        // Absent on records written before rows stated them: the rebuild then places the row by position.
        turnScope: AgentJournalTurnScopeSchema.optional(),
        // The row's execution provenance, carried into the rebuilt epoch. Absent on records written
        // before rows carried it.
        ownerFence: z.number().int().nonnegative().optional(),
        // The run executing a reusable child's row, kept apart from `ownerFence`. Absent on records
        // written before rows carried it.
        executionOwner: z.number().int().nonnegative().optional(),
        ...AgentJournalProducerLinkageFields
      })
    )
    .max(10_000)
    .optional()
})
export type AgentSessionRewindRecord = z.infer<typeof AgentSessionRewindRecordSchema>
export type AgentSessionRewindFork = NonNullable<AgentSessionRewindRecord['providerFork']>

/** A message a rewind can return to: a user message that opened its own turn. One sent into a
 *  running turn belongs to that turn, whose provider and journal order it differently, so a rewind
 *  goes back only to whole turns. `turnOpener` reads the message a turn record names as its opener,
 *  as restored history scopes its openers to their turns too. */
export function isAgentSessionRewindTarget(
  item: Pick<AgentJournalRenderItem, 'itemId' | 'body' | 'turnScope'>,
  turnOpener: (turnItemId: string) => string | undefined
): boolean {
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return false
  }
  return item.turnScope?.kind !== 'turn' || turnOpener(item.turnScope.turnItemId) === item.itemId
}

/**
 * The fork a rewind still owes the chat's next launch: it applies while the chat's provider
 * session is the one rewound, or the fork itself before the provider has written it. A prepared
 * one counts: recovery always completes it, so a launch before then must not resume the old one.
 */
export function pendingAgentSessionRewindFork(
  rewind: AgentSessionRewindRecord | undefined,
  headNativeId: string | undefined
): AgentSessionRewindFork | null {
  const fork = rewind?.providerFork
  if (!fork || rewind.phase === 'refused') {
    return null
  }
  return headNativeId === fork.replacesSessionId || headNativeId === fork.sessionId ? fork : null
}
export const isAgentSessionRewindRecord = (value: unknown): value is AgentSessionRewindRecord =>
  AgentSessionRewindRecordSchema.safeParse(value).success

export function isAgentSessionRewindResult(value: unknown): value is AgentSessionRewindResult {
  if (!value || typeof value !== 'object') {
    return false
  }
  const result = value as Partial<AgentSessionRewindResult>
  return typeof result.itemId === 'string' && typeof result.epoch === 'string'
}
