import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { deploymentEventSchema, type DeploymentEvent } from './deployment-events'
import { foldDeployment } from './deployment-lifecycle'
import type { DeploymentState } from './deployment-state'
import { changedRestoreTarget } from './promotion-lineage'
import { storeReviewCount } from './review-count'
import { storeCommand } from './selection-send'
import type { ShadowLedger } from './shadow-ledger'
import { readDeployment, recordOf, type StoredDeployment } from './stored-deployment'

export type Result =
  | { ok: true; replayed?: true; reasons: DecisionReason[] }
  | { ok: false; reasons: DecisionReason[] }

export const refuse = (code: string, subject: string | null = null): Result => ({
  ok: false,
  reasons: [decisionReason(code, subject)]
})

export type EventBody = DeploymentEvent extends infer Event
  ? Event extends DeploymentEvent
    ? Omit<Event, 'eventId' | 'at'>
    : never
  : never

/** A caller's ID can never pass for one of our own steps. */
export const actionEventId = (operationId: string): string => `action:${operationId}`

export class DeploymentDraft {
  readonly revision: number
  lifecycle: DeploymentState
  shadow: ShadowLedger
  isOpen: boolean

  constructor(
    readonly key: StateKey,
    stored: StoredDeployment,
    readonly now: number
  ) {
    this.revision = stored.revision
    this.lifecycle = stored.lifecycle
    this.shadow = stored.shadow
    this.isOpen = stored.isOpen
  }

  /** Give the operation ID of a person's action, so that a repeat finds it in the history. */
  fold(body: EventBody, operationId?: string): Result {
    const event = deploymentEventSchema.safeParse({
      ...body,
      eventId: operationId
        ? actionEventId(operationId)
        : `step:${this.lifecycle.history.length + 1}`,
      at: this.now
    })
    if (!event.success) {
      // stored, it would make the whole record unreadable
      return refuse('event_malformed', body.type)
    }
    const { state, outcome } = foldDeployment(this.lifecycle, event.data)
    this.lifecycle = state
    return outcome
  }
}

/**
 * Reloads, applies and saves in one transaction, together with the row of any command that the change
 * asks for. A change that throws leaves everything as it was.
 */
export function changeDeployment<T>(
  records: EvaluationRecords,
  key: StateKey,
  now: number,
  change: (draft: DeploymentDraft) => T
): T {
  return records.transaction(() => {
    const stored = readDeployment(records, key)
    const draft = new DeploymentDraft(key, stored, now)
    const restoreTo = changedRestoreTarget(records, stored.lifecycle)
    if (restoreTo) {
      draft.fold({ type: 'restore-target', restoreTo })
    }
    const result = change(draft)
    const { lifecycle, shadow, isOpen } = draft
    if (lifecycle !== stored.lifecycle || shadow !== stored.shadow || isOpen !== stored.isOpen) {
      records.saveState(key, stored.revision, { state: recordOf(draft), isOpen, at: now })
      storeCommand(records, key, draft, now)
      storeReviewCount(records, key, lifecycle, now)
    }
    return result
  })
}
