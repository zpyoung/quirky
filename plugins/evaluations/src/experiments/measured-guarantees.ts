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

export type GuaranteeScenario = {
  name: string
  contracts: Readonly<Record<string, number>>
  support: TrialAccessSupport
  /** The codes `trialGuaranteeProblems` must answer for this scenario, in order. */
  codes: string[]
}

const ALL_CONTRACTS: Readonly<Record<string, number>> = Object.fromEntries(
  TRIAL_CONTRACTS.map((name) => [name, 1])
)
const QUALIFIED: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'confined',
  filesOutsideWorkspace: 'denied',
  hardCostCap: true
}

/**
 * Conformance fixtures for the lanes that consume measured trials (FAB-21, FAB-26): the same host
 * answers must be read the same way everywhere. The `current-host` scenario is what a host answers
 * today: file tools held by hooks, but no every-tool or shell containment claim and no hard cost
 * cap, so measured mode stays disabled there until each answer is proven on a signed-in Mac.
 */
export const GUARANTEE_SCENARIOS: readonly GuaranteeScenario[] = [
  { name: 'qualified', contracts: ALL_CONTRACTS, support: QUALIFIED, codes: [] },
  {
    name: 'old-host',
    contracts: { 'sessions.chats': 1 },
    support: { isolated: true, filesOutsideWorkspace: 'not-denied' },
    codes: [
      'contract_missing',
      'contract_missing',
      'contract_missing',
      'contract_missing',
      'writes_not_confined',
      'files_outside_not_denied',
      'cost_cap_not_hard'
    ]
  },
  {
    name: 'not-isolated',
    contracts: ALL_CONTRACTS,
    support: { ...QUALIFIED, isolated: false },
    codes: ['not_isolated']
  },
  {
    name: 'writes-not-confined',
    contracts: ALL_CONTRACTS,
    support: { ...QUALIFIED, workspaceWrites: 'not-confined' },
    codes: ['writes_not_confined']
  },
  {
    name: 'current-host',
    contracts: ALL_CONTRACTS,
    support: {
      isolated: true,
      workspaceWrites: 'not-confined',
      filesOutsideWorkspace: 'not-denied',
      hardCostCap: false
    },
    codes: ['writes_not_confined', 'files_outside_not_denied', 'cost_cap_not_hard']
  },
  {
    name: 'between-replies-cost',
    contracts: ALL_CONTRACTS,
    support: { ...QUALIFIED, hardCostCap: false },
    codes: ['cost_cap_not_hard']
  }
]
