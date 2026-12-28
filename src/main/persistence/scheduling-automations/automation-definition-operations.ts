import { randomUUID } from 'node:crypto'
import { invalidateLocalWorktreeMetadataPruneInputs } from '../../local-worktree-metadata-prune-gate'
import type {
  Automation,
  AutomationCreateInput,
  AutomationRun,
  AutomationUpdateInput
} from '../../../shared/automations-types'
import type { PersistedState } from '../../../shared/persisted-state-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host'
import {
  foldLegacyLaunchAgentArgs,
  legacyLaunchOverridesAgentArgs,
  migrateLegacyAutomationLaunchArgs,
  normalizeAutomationLaunchOverrides
} from '../../../shared/fork-automation-launch-settings/automation-launch-overrides-migration'
import type { WorkspaceRunContext } from '../../../shared/task-source-context'
import { normalizeAutomationPrecheck } from '../../../shared/automation-precheck'
import {
  assertAutomationExtraAgentArgs,
  storedExtraAgentArgs
} from '../../../shared/automation-extra-agent-args-record'
import { hasValidAutomationAgentSurface } from '../../../shared/automation-agent-id'
import { nextAutomationOccurrenceAfter } from '../../../shared/automation-schedule-occurrences'
import {
  applyAutomationExecutionTarget,
  deriveAutomationExecutionTargetForCreate,
  deriveAutomationExecutionTargetForUpdate
} from '../../../shared/automation-execution-target'
import {
  assertAutomationDestination,
  assertAutomationOwnerFence,
  assertAutomationWorkspaceModePrecondition,
  assertExecutionTargetMatchesDestination,
  type AutomationDestination,
  type AutomationOwnerPrecondition,
  type AutomationUpdatePreconditions
} from '../../../shared/automation-owner-precondition'
import {
  getAutomationContextsForRepo,
  getAutomationSchedulerOwner,
  normalizeAutomationSessionReuse,
  normalizeAutomationSetupDecisionForWorkspaceMode
} from './automation-context-migration'
import {
  automationProjectionContext,
  automationWorkspaceSshPin,
  sshTargetGenerationForConnection,
  type AutomationStorageAuthority
} from './automation-owner-projection'

export type AutomationDefinitionOperations = {
  state: PersistedState
  storageAuthority: AutomationStorageAuthority
  flush: (repoApprovalsChanged?: boolean) => void
  recordCreated: () => void
  recordAutomationRunsMutation?: (runs: readonly AutomationRun[]) => void
}

const MAX_AUTOMATION_SETUP_APPROVALS = 20

function rememberSetupApproval(
  state: PersistedState,
  automation: Automation,
  hash: string
): boolean {
  const repo = approvalRepo(state, automation)
  if (!repo) {
    return false
  }
  const host = getRepoExecutionHostId(repo)
  const trusted = state.ui.trustedQuirkyHooks ?? {}
  const grant = Object.hasOwn(trusted, repo.id) ? trusted[repo.id] : undefined
  const previous = grant?.automationSetupByHost?.[host] ?? []
  if (previous[0] === hash) {
    return false
  }
  const hashes = [hash]
  for (const prior of previous) {
    if (hashes.length >= MAX_AUTOMATION_SETUP_APPROVALS) {
      break
    }
    if (prior !== hash) {
      hashes.push(prior)
    }
  }
  state.ui = {
    ...state.ui,
    trustedQuirkyHooks: {
      ...trusted,
      [repo.id]: {
        ...grant,
        automationSetupByHost: { ...grant?.automationSetupByHost, [host]: hashes }
      }
    }
  }
  return true
}

/** Pi-Bolt is a structured chat engine only; a terminal Pi-Bolt record must never persist. */
function assertValidAutomationAgentSurface(automation: Automation): void {
  if (!hasValidAutomationAgentSurface(automation)) {
    throw new Error('Pi-Bolt automations run as chat.')
  }
}

function approvedSetupHashFor(
  decision: Automation['setupDecision'],
  hash: string | null | undefined
): string | undefined {
  return decision === 'run' && hash && /^[a-f0-9]{64}$/.test(hash) ? hash : undefined
}

function approvalRepo(state: PersistedState, automation: Automation) {
  const repoId = automation.runContext?.repoId ?? automation.projectId
  const hostId = automation.runContext?.hostId
  const matches = state.repos.filter(
    (entry) => entry.id === repoId && (!hostId || getRepoExecutionHostId(entry) === hostId)
  )
  return matches.length === 1 ? matches[0] : undefined
}

export function listAutomations(state: PersistedState): Automation[] {
  return (state.automations ?? [])
    .map((automation) =>
      normalizeAutomationSessionReuse(migrateLegacyAutomationLaunchArgs(automation))
    )
    .sort((left, right) => left.name.localeCompare(right.name))
}

export function createAutomation(
  operations: AutomationDefinitionOperations,
  input: AutomationCreateInput,
  options?: { destination?: AutomationDestination }
): Automation {
  if (input.creationKey) {
    const existing = (operations.state.automations ?? []).find(
      (automation) => automation.creationKey === input.creationKey
    )
    if (existing) {
      return existing
    }
  }
  const repo = operations.state.repos.find((entry) => entry.id === input.projectId)
  const now = Date.now()
  const workspaceId = input.workspaceMode === 'existing' ? (input.workspaceId ?? null) : null
  const workspaceSshPin = automationWorkspaceSshPin(operations.state, workspaceId)
  const executionTarget = deriveAutomationExecutionTargetForCreate({
    repo,
    sshTargetGeneration: sshTargetGenerationForConnection(operations.state, repo?.connectionId),
    workspaceSshPin
  })
  if (options?.destination) {
    const context = automationProjectionContext(
      operations.state,
      operations.storageAuthority,
      false
    )
    assertAutomationDestination(options.destination, context)
    assertExecutionTargetMatchesDestination(executionTarget, options.destination, workspaceSshPin)
  }
  const schedulerOwner = getAutomationSchedulerOwner(repo)
  const contexts = getAutomationContextsForRepo(repo, operations.state.projectHostSetups ?? [])
  const extraAgentArgs = storedExtraAgentArgs(
    foldLegacyLaunchAgentArgs(
      input.extraAgentArgs,
      legacyLaunchOverridesAgentArgs(input.launchOverrides)
    )
  )
  const launchOverrides = normalizeAutomationLaunchOverrides(input.launchOverrides)
  const automation: Automation = {
    id: randomUUID(),
    ...(input.creationKey ? { creationKey: input.creationKey } : {}),
    name: input.name.trim() || 'Untitled automation',
    prompt: input.prompt,
    precheck: normalizeAutomationPrecheck(input.precheck),
    agentId: input.agentId,
    ...(input.launchSurface === 'chat' ? { launchSurface: input.launchSurface } : {}),
    ...(extraAgentArgs !== undefined ? { extraAgentArgs } : {}),
    ...(launchOverrides ? { launchOverrides } : {}),
    // Why own contexts win: a wire context speaks the client's perspective —
    // 'runtime:<id>' is a client-assigned name this store cannot interpret, and
    // persisting it makes the projection orphan a record this authority owns.
    runContext: contexts.runContext ?? input.runContext ?? null,
    sourceContext: contexts.sourceContext ?? input.sourceContext ?? null,
    projectId: input.projectId,
    ...executionTarget,
    schedulerOwner,
    workspaceMode: input.workspaceMode,
    workspaceId,
    baseBranch: input.workspaceMode === 'new_per_run' ? (input.baseBranch ?? null) : null,
    setupDecision: normalizeAutomationSetupDecisionForWorkspaceMode(
      input.workspaceMode,
      input.setupDecision
    ),
    reuseSession: input.workspaceMode === 'existing' ? (input.reuseSession ?? false) : false,
    timezone: input.timezone,
    rrule: input.rrule,
    dtstart: input.dtstart,
    enabled: input.enabled ?? true,
    nextRunAt: nextAutomationOccurrenceAfter(input.rrule, input.dtstart, now, input.timezone),
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: input.missedRunGraceMinutes ?? 720,
    createdAt: now,
    updatedAt: now
  }
  const approvedSetupHash = approvedSetupHashFor(automation.setupDecision, input.approvedSetupHash)
  if (approvedSetupHash) {
    automation.approvedSetupHash = approvedSetupHash
  }
  assertAutomationExtraAgentArgs(automation)
  assertValidAutomationAgentSurface(automation)
  operations.state.automations = [...(operations.state.automations ?? []), automation]
  const repoApprovalsChanged = Boolean(
    approvedSetupHash && rememberSetupApproval(operations.state, automation, approvedSetupHash)
  )
  operations.recordCreated()
  operations.flush(repoApprovalsChanged)
  return automation
}

/** Runs missed during a deliberate pause stay skipped; missed-run grace covers downtime only. */
function nextRunAtFromNow(automation: Automation): number {
  try {
    return nextAutomationOccurrenceAfter(
      automation.rrule,
      automation.dtstart,
      Date.now(),
      automation.timezone
    )
  } catch {
    // An unreadable stored schedule must not block the edit; the scheduler reports it when due.
    return automation.nextRunAt
  }
}

export function updateAutomation(
  operations: AutomationDefinitionOperations,
  id: string,
  updates: AutomationUpdateInput,
  options?: AutomationUpdatePreconditions
): Automation {
  const index = (operations.state.automations ?? []).findIndex((entry) => entry.id === id)
  if (index === -1) {
    throw new Error('Automation not found.')
  }
  const current = migrateLegacyAutomationLaunchArgs(operations.state.automations[index])
  const projectionContext = automationProjectionContext(
    operations.state,
    operations.storageAuthority,
    false
  )
  assertAutomationOwnerFence({
    automation: current,
    expectedOwner: options?.expectedOwner,
    operation: 'mutate',
    context: projectionContext
  })
  if (options?.destination) {
    assertAutomationDestination(options.destination, projectionContext)
  }
  assertAutomationWorkspaceModePrecondition(current, options?.expectedWorkspaceMode)
  // Why: the renderer forwards a Partial verbatim, so `{ enabled: undefined }` survives structuredClone
  // and would blank the stored value in the spread below. Explicit clears go through the `null` branches.
  const definedUpdates = Object.fromEntries(
    Object.entries(updates).filter(([, value]) => value !== undefined)
  ) as AutomationUpdateInput
  const repoId = updates.projectId ?? current.projectId
  const repo = operations.state.repos.find((entry) => entry.id === repoId)
  const selectorMoveRequested =
    updates.projectId !== undefined || options?.destination !== undefined
  const schedulerOwner =
    selectorMoveRequested && repo ? getAutomationSchedulerOwner(repo) : current.schedulerOwner
  const contexts = getAutomationContextsForRepo(repo, operations.state.projectHostSetups ?? [])
  const rrule = updates.rrule ?? current.rrule
  const dtstart = updates.dtstart ?? current.dtstart
  const timezone = updates.timezone ?? current.timezone
  const scheduleChanged = updates.rrule !== undefined || updates.dtstart !== undefined
  const resumed = !current.enabled && definedUpdates.enabled === true
  const workspaceMode = updates.workspaceMode ?? current.workspaceMode
  // Omitted preserves; empty or whitespace clears.
  const extraAgentArgs = storedExtraAgentArgs(
    foldLegacyLaunchAgentArgs(
      Object.hasOwn(definedUpdates, 'extraAgentArgs')
        ? definedUpdates.extraAgentArgs
        : current.extraAgentArgs,
      legacyLaunchOverridesAgentArgs(definedUpdates.launchOverrides)
    )
  )
  const normalizedLaunchOverrides = Object.hasOwn(definedUpdates, 'launchOverrides')
    ? definedUpdates.launchOverrides === null
      ? null
      : normalizeAutomationLaunchOverrides(definedUpdates.launchOverrides)
    : current.launchOverrides
  const suppliedSetupHash = definedUpdates.approvedSetupHash
  const merged: Automation = {
    ...current,
    ...definedUpdates,
    approvedSetupHash: undefined,
    name: updates.name !== undefined ? updates.name.trim() || 'Untitled automation' : current.name,
    precheck: Object.hasOwn(definedUpdates, 'precheck')
      ? normalizeAutomationPrecheck(definedUpdates.precheck)
      : normalizeAutomationPrecheck(current.precheck),
    ...(normalizedLaunchOverrides ? { launchOverrides: normalizedLaunchOverrides } : {}),
    projectId: repoId,
    // Why the wire object is ignored: contexts are the storing authority's own
    // registry speaking. A move restates them from that registry, anything else
    // keeps the stored value; an explicit null still clears.
    runContext:
      definedUpdates.runContext === null
        ? null
        : selectorMoveRequested
          ? (contexts.runContext ?? definedUpdates.runContext ?? null)
          : (current.runContext ?? contexts.runContext),
    sourceContext:
      definedUpdates.sourceContext === null
        ? null
        : selectorMoveRequested
          ? (contexts.sourceContext ?? definedUpdates.sourceContext ?? null)
          : (current.sourceContext ?? contexts.sourceContext),
    schedulerOwner,
    workspaceMode,
    workspaceId:
      workspaceMode === 'existing'
        ? Object.hasOwn(definedUpdates, 'workspaceId')
          ? (definedUpdates.workspaceId ?? null)
          : current.workspaceId
        : null,
    baseBranch:
      workspaceMode === 'new_per_run'
        ? Object.hasOwn(definedUpdates, 'baseBranch')
          ? (definedUpdates.baseBranch ?? null)
          : (current.baseBranch ?? null)
        : null,
    setupDecision:
      workspaceMode === 'new_per_run'
        ? Object.hasOwn(definedUpdates, 'setupDecision')
          ? normalizeAutomationSetupDecisionForWorkspaceMode(
              workspaceMode,
              definedUpdates.setupDecision
            )
          : normalizeAutomationSetupDecisionForWorkspaceMode(workspaceMode, current.setupDecision)
        : undefined,
    reuseSession:
      workspaceMode === 'existing'
        ? (updates.reuseSession ?? current.reuseSession ?? false)
        : false,
    rrule,
    dtstart,
    nextRunAt: scheduleChanged
      ? nextAutomationOccurrenceAfter(rrule, dtstart, Date.now(), timezone)
      : resumed || timezone !== current.timezone
        ? nextRunAtFromNow({ ...current, timezone })
        : current.nextRunAt,
    updatedAt: Date.now()
  }
  if (extraAgentArgs === undefined) {
    delete merged.extraAgentArgs
  } else {
    merged.extraAgentArgs = extraAgentArgs
  }
  assertAutomationExtraAgentArgs(merged)
  assertValidAutomationAgentSurface(merged)
  if (Object.hasOwn(definedUpdates, 'launchOverrides') && !normalizedLaunchOverrides) {
    delete merged.launchOverrides
  }
  const previousPin = automationWorkspaceSshPin(operations.state, current.workspaceId)
  const workspaceSshPin = automationWorkspaceSshPin(operations.state, merged.workspaceId)
  const workspaceSshPinMoved = previousPin?.targetId !== workspaceSshPin?.targetId
  const executionTarget = deriveAutomationExecutionTargetForUpdate({
    current,
    repo,
    selectorMoveRequested,
    sshTargetGeneration: sshTargetGenerationForConnection(operations.state, repo?.connectionId),
    workspaceSshPin,
    workspaceSshPinMoved
  })
  if (options?.destination) {
    assertExecutionTargetMatchesDestination(executionTarget, options.destination, workspaceSshPin)
  }
  const updated = applyAutomationExecutionTarget(
    merged,
    executionTarget,
    workspaceSshPinMoved ? undefined : workspaceSshPin
  )
  const sameSetupOwner =
    updated.projectId === current.projectId &&
    updated.baseBranch === current.baseBranch &&
    updated.schedulerOwner === current.schedulerOwner &&
    updated.executionTargetType === current.executionTargetType &&
    updated.executionTargetId === current.executionTargetId &&
    updated.executionTargetGeneration === current.executionTargetGeneration &&
    updated.runContext?.hostId === current.runContext?.hostId &&
    updated.runContext?.projectHostSetupId === current.runContext?.projectHostSetupId &&
    updated.runContext?.path === current.runContext?.path
  const approvedSetupHash = approvedSetupHashFor(
    updated.setupDecision,
    suppliedSetupHash !== undefined
      ? suppliedSetupHash
      : sameSetupOwner
        ? current.approvedSetupHash
        : undefined
  )
  if (approvedSetupHash) {
    updated.approvedSetupHash = approvedSetupHash
  } else {
    delete updated.approvedSetupHash
  }
  // Replaced, not patched in place: the list projection caches on array identity.
  operations.state.automations = operations.state.automations.map((entry) =>
    entry.id === id ? updated : entry
  )
  operations.flush(
    Boolean(
      approvedSetupHash &&
      suppliedSetupHash &&
      rememberSetupApproval(operations.state, updated, approvedSetupHash)
    )
  )
  return updated
}

/**
 * Writes the run target a legacy record resolved to, once: a record that already has one keeps it,
 * so a stamp can never retarget an automation the user or a migration placed.
 */
export function stampLegacyAutomationRunContext(
  operations: AutomationDefinitionOperations,
  id: string,
  runContext: WorkspaceRunContext
): boolean {
  const current = (operations.state.automations ?? []).find((entry) => entry.id === id)
  if (!current || current.runContext) {
    return false
  }
  // Replaced, not patched in place: the list projection caches on array identity.
  operations.state.automations = operations.state.automations.map((entry) =>
    entry.id === id ? { ...entry, runContext } : entry
  )
  operations.flush()
  return true
}

export function deleteAutomation(
  operations: AutomationDefinitionOperations,
  id: string,
  options?: { expectedOwner?: AutomationOwnerPrecondition }
): void {
  const automation = (operations.state.automations ?? []).find((entry) => entry.id === id)
  if (automation) {
    assertAutomationOwnerFence({
      automation,
      expectedOwner: options?.expectedOwner,
      operation: 'mutate',
      context: automationProjectionContext(operations.state, operations.storageAuthority, false)
    })
  }
  operations.state.automations = (operations.state.automations ?? []).filter(
    (entry) => entry.id !== id
  )
  operations.state.automationRuns = (operations.state.automationRuns ?? []).filter(
    (entry) => entry.automationId !== id
  )
  operations.recordAutomationRunsMutation?.(operations.state.automationRuns)
  // Why: the automation and its unfinished runs were pinning their workspace; both are gone (#17775).
  invalidateLocalWorktreeMetadataPruneInputs()
  operations.flush()
}
