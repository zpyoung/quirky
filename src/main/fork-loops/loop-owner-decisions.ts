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
import type { PauseReason } from '../../shared/fork-loops/loop-types'
import { stripUnsafeDisplayCharacters } from '../../shared/skill-display-text'
import { moveActionRevision } from './loop-action-revision'
import type { LoopCaller } from './loop-caller'
import { LoopStoreError, type StoredLoop } from './loop-database'
import { writeLoopRecords, type LoopRecordsDatabase } from './loop-database-write'
import {
  approveDecision,
  hasInterruptedDecisions,
  insertDecision,
  moveDecision,
  readDecision,
  readLastAnsweredDecision,
  readOpenDecision,
  settleInterruptedDecisions,
  supersedePendingDecision,
  supersedeUnusedReset,
  type LoopRestoreOrder,
  type StoredLoopDecision
} from './loop-owner-decision-store'
import { keepsResetQuestion } from './loop-reset-approval'
import type { LoopStore } from './loop-store'

/** What the loop service asks about proposals that wait for a person. */
export type LoopOwnerDecisions = {
  /** Ends approved changes that were running when the host stopped, from what they left behind. */
  recover(): void
  view(loopId: string): LoopOwnerDecisionsView | undefined
  /** Throws `loop_decision_required` while a proposal is pending or being applied. */
  assertMayResume(loopId: string): void
  /** Withdraws a pending proposal, in the caller's transaction when there is one. */
  supersede(loopId: string): void
  /** Withdraws what an edit made pointless, likewise: also a yes to a session not started yet. */
  edited(before: StoredLoop, after: StoredLoop): void
  /** Throws `loop_decision_required` while an approved change is being applied. */
  assertNoneRunning(loopId: string): void
  /** Declines a pending restore, for a person who accepted the files as they are elsewhere. */
  keepCurrentFiles(loopId: string, caller: LoopCaller | undefined): void
  /** Records the answer once, against the proposal the person saw; the loop itself stays paused. */
  decide(params: LoopDecideParams, caller: LoopCaller): Promise<void>
}

export type LoopDecisionExecutor = {
  /** Throws when the change can't start right now, which leaves the proposal pending. */
  assertReady?(loopId: string): void
  /** Makes an approved change. After a throw, what it left behind says how far it got. */
  execute(
    loopId: string,
    decision: PendingLoopDecision,
    restore: LoopRestoreOrder | null
  ): Promise<'applied' | 'failed'>
}

export type LoopOwnerDecisionsDeps = {
  database: LoopRecordsDatabase
  /** A kind without one can't be approved on this host. */
  executors?: Partial<Record<PendingLoopDecision['kind'], LoopDecisionExecutor>>
  now?(): number
}

export type LoopDecisionProposal = Omit<
  PendingLoopDecision,
  'id' | 'proposedAt' | 'approvalBlocked' | 'preview'
> & {
  preview: Omit<PendingLoopDecision['preview'], 'moreFiles'>
  approvalBlocked?: Exclude<PendingLoopDecision['approvalBlocked'], 'recovery-unsupported'>
  /** Why the loop pauses; by default it only waits for the answer. */
  pause?: { reason: PauseReason; detail: string }
  /** What approving does. Kept on the host: a client only ever sees the preview. */
  restore?: LoopRestoreOrder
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
    database: LoopRecordsDatabase
    store: Pick<LoopStore, 'getLoop' | 'updateLoop'>
    now?(): number
    newId?(): string
  },
  loopId: string,
  { pause, restore, ...proposal }: LoopDecisionProposal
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
  return writeLoopRecords(deps.database, (db) => {
    const loop = deps.store.getLoop(loopId)
    if (!loop || (loop.state !== 'running' && loop.state !== 'needs-you')) {
      throw new LoopStoreError('loop_invalid_transition', `Loop ${loopId} is not running`)
    }
    if (readOpenDecision(db, loopId)) {
      throw new LoopStoreError('loop_decision_required', `Loop ${loopId} already has a decision`)
    }
    insertDecision(db, loopId, request, restore ?? null)
    deps.store.updateLoop(loopId, {
      state: 'paused',
      pauseReason: pause?.reason ?? 'ask-before-next',
      pauseDetail: pause?.detail ?? null,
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
  const blockedApproval = ({
    request,
    restore
  }: StoredLoopDecision): PendingLoopDecision['approvalBlocked'] => {
    if (!executors[request.kind]) {
      return 'recovery-unsupported'
    }
    return request.kind === 'restore' && !restore ? 'snapshot-missing' : request.approvalBlocked
  }

  const assertNoneRunning = (loopId: string): void => {
    if (readOpenDecision(database.connection(), loopId)?.state === 'approved') {
      throw new LoopStoreError(
        'loop_decision_required',
        LOOP_UNAVAILABLE_ACTION_TEXT['decision-running']
      )
    }
  }

  const settle = (loopId: string, id: string, state: SettledLoopDecision['state']): void =>
    writeLoopRecords(database, (db) =>
      moveDecision(db, { loopId, id, from: 'approved' }, { state, at: now() })
    )

  const supersede = (loopId: string): void => {
    const open = readOpenDecision(database.connection(), loopId)
    if (open?.state === 'pending') {
      writeLoopRecords(database, (db) => supersedePendingDecision(db, loopId, now()))
    }
  }

  return {
    recover: () => {
      if (hasInterruptedDecisions(database.connection())) {
        writeLoopRecords(database, (db) => settleInterruptedDecisions(db, now()))
      }
    },

    view: (loopId) => {
      const db = database.connection()
      const open = readOpenDecision(db, loopId)
      const last = readLastAnsweredDecision(db, loopId)
      if (!open && !last) {
        return undefined
      }
      const blocked = open?.state === 'pending' ? blockedApproval(open) : undefined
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

    assertNoneRunning,

    assertMayResume: (loopId) => {
      assertNoneRunning(loopId)
      if (readOpenDecision(database.connection(), loopId)) {
        throw new LoopStoreError(
          'loop_decision_required',
          LOOP_UNAVAILABLE_ACTION_TEXT['decision-required']
        )
      }
    },

    keepCurrentFiles: (loopId, caller) => {
      const open = readOpenDecision(database.connection(), loopId)
      if (open?.state === 'pending' && open.request.kind === 'restore') {
        const target = { loopId, id: open.request.id, from: 'pending' as const }
        const answer = { state: 'declined' as const, at: now(), answeredBy: caller?.kind }
        writeLoopRecords(database, (db) => {
          moveDecision(db, target, answer)
          moveActionRevision(db, loopId)
        })
      }
    },

    supersede,

    edited: (before, after) => {
      if (after.revisions.config !== before.revisions.config) {
        supersede(after.id)
      }
      if (after.state === 'paused' && !keepsResetQuestion(before, after)) {
        writeLoopRecords(database, (db) => supersedeUnusedReset(db, after.id, now()))
      }
    },

    decide: async ({ loopId, decisionId, answer }, caller) => {
      // read and answered in one transaction, so two people answering at once can't both win
      const approved = writeLoopRecords(database, (db): StoredLoopDecision | null => {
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
        const blocked = answer === 'approve' ? blockedApproval(decision) : undefined
        if (blocked) {
          throw new LoopStoreError('loop_config_unsupported', LOOP_UNAVAILABLE_ACTION_TEXT[blocked])
        }
        const target = { loopId, id: decisionId }
        const answered = { at: now(), answeredBy: caller.kind }
        if (answer === 'decline') {
          moveDecision(db, { ...target, from: 'pending' }, { state: 'declined', ...answered })
          moveActionRevision(db, loopId)
          return null
        }
        executors[request.kind]?.assertReady?.(loopId)
        approveDecision(db, target, answered)
        moveActionRevision(db, loopId)
        return decision
      })
      const executor = approved && executors[approved.request.kind]
      if (!approved || !executor) {
        return
      }
      const { request, restore } = approved
      let result: 'applied' | 'failed'
      try {
        result = await executor.execute(loopId, request, restore)
      } catch (error) {
        console.warn('[loops] an approved change did not report its end', error)
        writeLoopRecords(database, (db) =>
          settleInterruptedDecisions(db, now(), { loopId, id: request.id })
        )
        return
      }
      settle(loopId, request.id, result)
    }
  }
}
