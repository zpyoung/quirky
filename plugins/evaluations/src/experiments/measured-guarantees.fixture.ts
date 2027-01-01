import { TRIAL_CONTRACTS, type TrialAccessSupport } from './measured-guarantees'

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
