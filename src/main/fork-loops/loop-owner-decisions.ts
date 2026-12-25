import { randomUUID } from 'node:crypto'
import type { LoopDecideParams } from '../../shared/fork-loops/adaptive-loop-api'
import { redactLoopAttemptText } from '../../shared/fork-loops/loop-attempt'
import { LOOP_UNAVAILABLE_ACTION_TEXT } from '../../shared/fork-loops/loop-action-availability'
import {
  OWNER_DECISION_FILE_LIMIT,
  PendingLoopDecisionSchema,
  type LoopOwnerDecisionsView,
  type PendingLoopDecision,
  type SettledLoopDecision
} from '../../shared/fork-loops/loop-owner-decision'
import { stripUnsafeDisplayCharacters } from '../../shared/skill-display-text'
import type { LoopCaller } from './loop-caller'
import { LoopStoreError, type LoopDatabase } from './loop-database'
import {
  hasInterruptedDecisions,
  insertDecision,
  markInterruptedDecisionsUnknown,
  moveDecision,
  readDecision,
  readLastAnsweredDecision,
  readOpenDecision,
  type StoredLoopDecision
} from './loop-owner-decision-store'
import type { LoopStore } from './loop-store'

/** What the loop service asks about proposals that wait for a person. */
export type LoopOwnerDecisions = {
  /** An approved change that was running when the host stopped has an unknown result. */
  recover(): void
  view(loopId: string): LoopOwnerDecisionsView | undefined
  /** Throws `loop_decision_required` while a proposal is pending or being applied. */
  assertMayResume(loopId: string): void
  /** Withdraws a pending proposal, in the caller's transaction when there is one. */
  supersede(loopId: string): void
  /** Records the answer once, against the proposal the person saw; the loop itself stays paused. */
  decide(params: LoopDecideParams, caller: LoopCaller): Promise<void>
}

/** Makes an approved change. A throw means nobody knows how far it got. */
type LoopDecisionExecutor = (
  loopId: string,
  decision: PendingLoopDecision
) => Promise<'applied' | 'failed'>

export type LoopOwnerDecisionsDeps = {
  database: Pick<LoopDatabase, 'connection' | 'write'>
  /** None is registered until loops can restore or reset a workspace, so nothing can be approved. */
  executors?: Partial<Record<PendingLoopDecision['kind'], LoopDecisionExecutor>>
  now?(): number
}

export type LoopDecisionProposal = Omit<
  PendingLoopDecision,
  'id' | 'proposedAt' | 'approvalBlocked' | 'preview'
> & {
  preview: Omit<PendingLoopDecision['preview'], 'moreFiles'>
  approvalBlocked?: Exclude<PendingLoopDecision['approvalBlocked'], 'recovery-unsupported'>
}

const APPROVED_STATES: ReadonlySet<StoredLoopDecision['state']> = new Set([
  'approved',
  'applied',
  'failed',
  'unknown'
])

function stale(): LoopStoreError {
  return new LoopStoreError(
    'loop_decision_stale',
    'This decision was already answered or replaced. Showing the current state.'
  )
}

function hostText(value: string): string {
  return redactLoopAttemptText(value) ?? ''
}

/**
 * Asks the loop's owner about a change, and pauses the loop until they answer. Only host code calls
 * this: no request can create a proposal. A running driver must return after it.
 */
export function proposeLoopDecision(
  deps: {
    database: Pick<LoopDatabase, 'write'>
    store: Pick<LoopStore, 'getLoop' | 'updateLoop'>
    now?(): number
    newId?(): string
  },
  loopId: string,
  proposal: LoopDecisionProposal
): PendingLoopDecision {
  const { files, keeps, cannotUndo } = proposal.preview
  const request = PendingLoopDecisionSchema.parse({
    ...proposal,
    id: deps.newId?.() ?? randomUUID(),
    proposedAt: deps.now?.() ?? Date.now(),
    title: hostText(proposal.title),
    reason: hostText(proposal.reason),
    preview: {
      // removals first, so a long list never hides one
      files: [...files]
        .sort((a, b) => Number(b.change === 'remove') - Number(a.change === 'remove'))
        .slice(0, OWNER_DECISION_FILE_LIMIT)
        .map(({ path, change }) => ({ path: stripUnsafeDisplayCharacters(path), change })),
      moreFiles: Math.max(0, files.length - OWNER_DECISION_FILE_LIMIT),
      keeps: keeps.map(hostText),
      cannotUndo: cannotUndo.map(hostText)
    }
  })
  return deps.database.write((db) => {
    const loop = deps.store.getLoop(loopId)
    if (!loop || (loop.state !== 'running' && loop.state !== 'needs-you')) {
      throw new LoopStoreError('loop_invalid_transition', `Loop ${loopId} is not running`)
    }
    if (readOpenDecision(db, loopId)) {
      throw new LoopStoreError('loop_decision_required', `Loop ${loopId} already has a decision`)
    }
    insertDecision(db, loopId, request)
    deps.store.updateLoop(loopId, {
      state: 'paused',
      pauseReason: 'ask-before-next',
      pauseDetail: null,
      nextIterationAt: null
    })
    return request
  })
}

export function createLoopOwnerDecisions({
  database,
  executors = {},
  now = Date.now
}: LoopOwnerDecisionsDeps): LoopOwnerDecisions {
  const blockedApproval = (request: PendingLoopDecision): PendingLoopDecision['approvalBlocked'] =>
    executors[request.kind] ? request.approvalBlocked : 'recovery-unsupported'

  const settle = (loopId: string, id: string, state: SettledLoopDecision['state']): void =>
    database.write((db) => moveDecision(db, { loopId, id, from: 'approved' }, { state, at: now() }))

  return {
    recover: () => {
      if (hasInterruptedDecisions(database.connection())) {
        database.write((db) => markInterruptedDecisionsUnknown(db, now()))
      }
    },

    view: (loopId) => {
      const db = database.connection()
      const open = readOpenDecision(db, loopId)
      const last = readLastAnsweredDecision(db, loopId)
      if (!open && !last) {
        return undefined
      }
      const blocked = open?.state === 'pending' ? blockedApproval(open.request) : undefined
      return {
        ...(open?.state === 'pending'
          ? { pending: { ...open.request, ...(blocked ? { approvalBlocked: blocked } : {}) } }
          : {}),
        ...(last && last.state !== 'pending'
          ? {
              last: {
                id: last.request.id,
                kind: last.request.kind,
                state: last.state,
                at: last.settledAt ?? last.request.proposedAt
              }
            }
          : {})
      }
    },

    assertMayResume: (loopId) => {
      const open = readOpenDecision(database.connection(), loopId)
      if (open) {
        throw new LoopStoreError(
          'loop_decision_required',
          LOOP_UNAVAILABLE_ACTION_TEXT[
            open.state === 'approved' ? 'decision-running' : 'decision-required'
          ]
        )
      }
    },

    supersede: (loopId) => {
      const open = readOpenDecision(database.connection(), loopId)
      if (open?.state === 'pending') {
        const target = { loopId, id: open.request.id, from: 'pending' as const }
        database.write((db) => moveDecision(db, target, { state: 'superseded', at: now() }))
      }
    },

    decide: async ({ loopId, decisionId, answer }, caller) => {
      // read and answered in one transaction, so two people answering at once can't both win
      const approved = database.write((db): PendingLoopDecision | null => {
        const decision = readDecision(db, loopId, decisionId)
        if (!decision) {
          throw stale()
        }
        const { request, state } = decision
        if (state !== 'pending') {
          const sameAnswer =
            answer === 'approve' ? APPROVED_STATES.has(state) : state === 'declined'
          if (!sameAnswer) {
            throw stale()
          }
          return null
        }
        const blocked = answer === 'approve' ? blockedApproval(request) : undefined
        if (blocked) {
          throw new LoopStoreError('loop_config_unsupported', LOOP_UNAVAILABLE_ACTION_TEXT[blocked])
        }
        moveDecision(
          db,
          { loopId, id: decisionId, from: 'pending' },
          {
            state: answer === 'approve' ? 'approved' : 'declined',
            at: now(),
            answeredBy: caller.kind
          }
        )
        return answer === 'approve' ? request : null
      })
      const execute = approved && executors[approved.kind]
      if (!approved || !execute) {
        return
      }
      let result: 'applied' | 'failed' | 'unknown' = 'unknown'
      try {
        result = await execute(loopId, approved)
      } catch (error) {
        console.warn('[loops] an approved change did not report its end', error)
      }
      settle(loopId, approved.id, result)
    }
  }
}
