import { decisionReason, type DecisionReason } from '../evidence/evidence-records'

/** What `sessions.accessSupport` answers, minus what a measured trial does not look at. */
export type TrialAccessSupport = {
  isolated: boolean
  /** Absent on older hosts, which then cannot be told apart from a confined one by this field. */
  workspaceWrites?: 'confined' | 'not-confined'
  filesOutsideWorkspace: 'denied' | 'not-denied'
  hardCostCap?: boolean
}

/**
 * The host contracts a measured trial needs together: chats it can start without a tab, limits it
 * can hold them to, isolation from the person's settings, and receipts for starts whose reply was
 * lost. `sessions.readOnly` is deliberately absent: a participant must write, inside its copy.
 */
export const TRIAL_CONTRACTS = [
  'sessions.chats',
  'sessions.limits',
  'sessions.isolated',
  'sessions.restricted',
  'sessions.reviewedStart'
] as const

/**
 * Why the host as probed cannot run a measured trial, one machine-readable reason each. Empty
 * means it can. A measured trial needs a provable spend maximum before billable work, so a
 * between-replies cost limit does not qualify. A missing field is a missing guarantee: older
 * hosts get no benefit of the doubt.
 */
export function trialGuaranteeProblems(
  contracts: Readonly<Record<string, number>>,
  support: TrialAccessSupport
): DecisionReason[] {
  const problems = TRIAL_CONTRACTS.filter((name) => contracts[name] !== 1).map((name) =>
    decisionReason('contract_missing', name)
  )
  if (!support.isolated) {
    problems.push(decisionReason('not_isolated', 'sessions.isolated'))
  }
  if (support.workspaceWrites !== 'confined') {
    problems.push(decisionReason('writes_not_confined', 'workspaceWrites'))
  }
  if (support.filesOutsideWorkspace !== 'denied') {
    problems.push(decisionReason('files_outside_not_denied', 'filesOutsideWorkspace'))
  }
  if (support.hardCostCap !== true) {
    problems.push(decisionReason('cost_cap_not_hard', 'hardCostCap'))
  }
  return problems
}

/**
 * Whether no trial can pass its cost limit, even while nobody looks. The host's deadline holds
 * time either way; cost needs the in-flight reply to be ended at the cap, which a between-replies
 * limit cannot promise, so this is false until a host advertises the hard cap.
 */
export const trialEnforcesLimits = (support: TrialAccessSupport): boolean =>
  support.hardCostCap === true
