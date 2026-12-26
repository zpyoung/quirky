import { z } from 'zod'

export const OWNER_DECISION_FILE_LIMIT = 50

const CountSchema = z.number().int().nonnegative()

/** Something the host proposes and only a person may approve. It never holds prompt or output text. */
export const PendingLoopDecisionSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(['restore', 'reset']),
    objectiveRevision: z.number().int().min(1),
    proposedAt: CountSchema,
    title: z.string(),
    reason: z.string(),
    evidenceIteration: z.object({ n: CountSchema, attempt: CountSchema }).strict().nullable(),
    preview: z
      .object({
        files: z
          .array(
            z.object({ path: z.string(), change: z.enum(['restore', 'remove', 'keep']) }).strict()
          )
          .max(OWNER_DECISION_FILE_LIMIT),
        moreFiles: CountSchema,
        keeps: z.array(z.string()),
        cannotUndo: z.array(z.string())
      })
      .strict(),
    /** Why it can't be approved on this host; declining always works. */
    approvalBlocked: z
      .enum(['recovery-unsupported', 'folder-no-recovery', 'snapshot-missing'])
      .optional()
  })
  .strict()
export type PendingLoopDecision = z.infer<typeof PendingLoopDecisionSchema>

export const SettledLoopDecisionSchema = z
  .object({
    id: z.string().min(1),
    kind: PendingLoopDecisionSchema.shape.kind,
    /** `unknown` means the host can't tell whether an approved change finished. */
    state: z.enum(['approved', 'declined', 'superseded', 'applied', 'failed', 'unknown']),
    at: CountSchema
  })
  .strict()
export type SettledLoopDecision = z.infer<typeof SettledLoopDecisionSchema>

export const LoopOwnerDecisionsSchema = z
  .object({
    pending: PendingLoopDecisionSchema.optional(),
    last: SettledLoopDecisionSchema.optional()
  })
  .strict()
export type LoopOwnerDecisionsView = z.infer<typeof LoopOwnerDecisionsSchema>

/**
 * Counters a client sends back so the host can refuse a request made against an older loop.
 * `config` moves when a setting changes; `action` also moves when the loop pauses, resumes or ends,
 * and when someone answers what a paused loop waits for.
 */
export const LoopRevisionsSchema = z.object({ action: CountSchema, config: CountSchema }).strict()
export type LoopRevisions = z.infer<typeof LoopRevisionsSchema>
