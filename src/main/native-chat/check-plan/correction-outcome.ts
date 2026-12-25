// How a request's correction went, judged from the checks as they stand once its turn has ended, and
// what they may say before that.

import {
  BEING_CORRECTED,
  type VerificationChecklist,
  type VerificationCorrection,
  type VerificationItem
} from '../../../shared/verification-checklist'
import type { StoredCorrection } from './check-plan-records'
import { digestOf } from './check-policy'

type EndedRequest = {
  claim: StoredCorrection | null
  /** Why none was started, as last decided. */
  withheld: string | null
  remaining: number
  /** Whether the chat's last turn was stopped. */
  interrupted: boolean
  items: readonly VerificationItem[]
}

export function correctionOutcome({
  claim,
  withheld,
  remaining,
  interrupted,
  items
}: EndedRequest): VerificationCorrection | null {
  const fails = items.some(({ status }) => status === 'failed')
  if (!claim) {
    return withheld !== null && fails
      ? { operationId: null, remaining, outcome: 'withheld', reason: withheld }
      : null
  }
  const said = (outcome: VerificationCorrection['outcome'], reason: string | null = null) => ({
    operationId: claim.operationId,
    remaining,
    outcome,
    reason
  })
  if (claim.state === 'claimed') {
    return said('unknown')
  }
  if (claim.state === 'overtaken' || claim.state === 'not-continued') {
    const reason = claim.state === 'overtaken' ? 'message-waiting' : 'not-continued'
    return said('not-started', interrupted ? 'stopped' : reason)
  }
  const statuses = claim.checks.map(
    (check) => items.find(({ id }) => id === `check:${check}`)?.status
  )
  if (!fails && statuses.every((status) => status === 'passed')) {
    return said('passed')
  }
  if (interrupted) {
    return said('stopped')
  }
  if (claim.state !== 'started') {
    return said('stopped', claim.state)
  }
  return said(fails ? 'failed' : 'unconfirmed')
}

/** `checklist` while the agent still works on `claim`. A run in between, passed or failed, is no
 *  result yet, and neither is a requirement that may rest on one. */
export function duringCorrection(
  checklist: VerificationChecklist,
  claim: Pick<StoredCorrection, 'operationId' | 'checks'>
): VerificationChecklist {
  const corrected = new Set(claim.checks.map((check) => `check:${check}`))
  const isSettled = ({ status }: VerificationItem): boolean =>
    status === 'passed' || status === 'failed'
  const items = checklist.items.map((item) =>
    corrected.has(item.id) || (item.kind === 'requirement' && isSettled(item))
      ? { ...item, status: 'pending' as const, reason: BEING_CORRECTED }
      : item
  )
  const reopened = checklist.items.filter(
    (item, at) => item.status === 'passed' && items[at] !== item
  )
  return {
    ...checklist,
    revision: `${checklist.revision}.${digestOf(['during', claim.operationId]).slice(0, 8)}`,
    items,
    openCount: checklist.openCount + reopened.length
  }
}
