import { MAX_AUTOMATION_RUNS_PER_AUTOMATION } from '../../../shared/automation-run-retention'
import {
  isFinalAutomationRunStatus,
  type Automation,
  type AutomationRun
} from '../../../shared/automations-types'
import type { PersistedState } from '../../../shared/persisted-state-types'
import { selectNewRows } from './quirkyd-catalog-row-identity'
import type { QuirkydMigrationAutomation } from '../../../shared/quirkyd-migration/quirkyd-migration-manifest'
import { quirkydScheduleLaunchPolicy } from './quirkyd-schedule-launch-policy'

export type PreparedQuirkydMigrationAutomationState = {
  incomingAutomations: Automation[]
  incomingRuns: AutomationRun[]
  newAutomations: Automation[]
  newRuns: AutomationRun[]
}

export function prepareQuirkydMigrationAutomationState(
  automations: readonly QuirkydMigrationAutomation[] | undefined,
  runs: readonly AutomationRun[] | undefined,
  state: PersistedState
): PreparedQuirkydMigrationAutomationState {
  const incomingAutomations = (automations ?? []).map(
    ({ scheduleLaunchPolicy, approvedSetupHash: _unverified, ...entry }) => {
      if (
        entry.enabled &&
        (!scheduleLaunchPolicy ||
          scheduleLaunchPolicy !== quirkydScheduleLaunchPolicy(entry, state.settings))
      ) {
        throw new Error(
          'quirkyd_migration_schedule_launch_policy_changed:Pause this automation and review its launch settings on the destination before enabling it.'
        )
      }
      // A catalog receipt proves data transfer, not review by a person on this host.
      if (entry.setupDecision === 'run') {
        entry.setupDecision = 'skip'
      }
      return structuredClone(entry)
    }
  )
  const incomingRuns = (runs ?? []).map((entry) => structuredClone(entry))
  const newAutomations = selectNewRows(
    incomingAutomations,
    state.automations,
    dormantConflict('automation')
  )
  if (
    newAutomations.length !== incomingAutomations.length &&
    incomingAutomations.some((row) => row.enabled && !newAutomations.includes(row))
  ) {
    throw new Error('quirkyd_migration_enabled_schedule_already_exists')
  }
  const newRuns = selectNewRows(
    incomingRuns,
    state.automationRuns,
    dormantConflict('automation_run')
  )
  assertRunOwnersExist(incomingAutomations, incomingRuns, state.automations)
  assertRunRetentionCapacity(incomingAutomations, incomingRuns, state.automationRuns)
  return { incomingAutomations, incomingRuns, newAutomations, newRuns }
}

export function applyPreparedQuirkydMigrationAutomationState(
  prepared: PreparedQuirkydMigrationAutomationState,
  state: PersistedState
): void {
  if (prepared.newAutomations.length > 0) {
    state.automations = [...state.automations, ...prepared.newAutomations]
  }
  if (prepared.newRuns.length > 0) {
    state.automationRuns = [...state.automationRuns, ...prepared.newRuns]
  }
}

function assertRunOwnersExist(
  incomingAutomations: readonly Automation[],
  incomingRuns: readonly AutomationRun[],
  existingAutomations: readonly Automation[]
): void {
  const automationIds = new Set([
    ...existingAutomations.map((entry) => entry.id),
    ...incomingAutomations.map((entry) => entry.id)
  ])
  for (const run of incomingRuns) {
    if (!automationIds.has(run.automationId)) {
      throw new Error(`quirkyd_migration_dormant_automation_run_owner_missing:${run.id}`)
    }
  }
}

function assertRunRetentionCapacity(
  incomingAutomations: readonly Automation[],
  incomingRuns: readonly AutomationRun[],
  existingRuns: readonly AutomationRun[]
): void {
  const incomingAutomationIds = new Set(incomingAutomations.map((entry) => entry.id))
  const idsByAutomation = new Map<string, Set<string>>()
  for (const run of [
    ...existingRuns.filter((entry) => incomingAutomationIds.has(entry.automationId)),
    ...incomingRuns
  ]) {
    if (!isFinalAutomationRunStatus(run.status)) {
      throw new Error(`quirkyd_migration_dormant_automation_run_active:${run.automationId}`)
    }
    const ids = idsByAutomation.get(run.automationId) ?? new Set<string>()
    ids.add(run.id)
    idsByAutomation.set(run.automationId, ids)
  }
  for (const [automationId, ids] of idsByAutomation) {
    if (ids.size > MAX_AUTOMATION_RUNS_PER_AUTOMATION) {
      throw new Error(`quirkyd_migration_dormant_automation_run_capacity:${automationId}`)
    }
  }
}

function dormantConflict(label: string): (id: string) => string {
  return (id) => `quirkyd_migration_dormant_id_conflict:${label}:${id}`
}
