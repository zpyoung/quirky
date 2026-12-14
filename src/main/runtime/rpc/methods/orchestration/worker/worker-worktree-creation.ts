/**
 * Creating the worktree a `--worktree new-child` / `new-top-level` dispatch asks for.
 *
 * `withAgentTerminal` is the whole difference between the two worker modes: a PTY worker's
 * worktree is created agent-first, so the startup terminal IS the worker, while a structured
 * worker's worktree is created with no agent at all and its session is created for the worktree
 * afterwards. Setup, default tabs and lineage are identical either way.
 */

import type { AgentLaunchPreferences } from '../../../../../../shared/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../shared/tui-agent'
import { suggestCreatureNameForPaths } from '../../../../../../shared/worktree-name-suggestion'
import { resolveWorkerSetupDecision } from '../../../../../../shared/rpc-contract/orchestration-worker-start-params'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db'
import { getWorkstreamWorkerHooks } from '../../../../orchestration/workstream-worker-hooks'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace-scope'
import type { WorkerEffect, WorkerSetupReceipt } from './worker-topology'
import type { WorkerCreationSource } from './worker-creation-source'

/** Whether a created worktree joined its workstream; `registered: false` names why it did not. */
export type WorkstreamMembershipReceipt =
  | { workstreamId: string; registered: true }
  | { workstreamId: string; registered: false; reason: string }

/** Records a worktree this start created as owned by the workstream; a failure never fails the start. */
export async function registerWorkstreamOwnedWorktree(args: {
  workstreamId: string
  hostId: string
  worktreeId: string
  branch: string | null
}): Promise<WorkstreamMembershipReceipt> {
  try {
    await getWorkstreamWorkerHooks().registerOwnedMember(args.workstreamId, {
      hostId: args.hostId,
      workspaceKey: worktreeWorkspaceKey(args.worktreeId),
      branch: args.branch
    })
    return { workstreamId: args.workstreamId, registered: true }
  } catch (error) {
    console.warn(
      '[orchestration] workstream member not registered',
      args.workstreamId,
      args.worktreeId,
      error
    )
    return {
      workstreamId: args.workstreamId,
      registered: false,
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}

/** No --name gets the creature name a nameless UI create gets, so first-work rename can replace it. */
export async function resolveWorkerWorktreeName(
  runtime: {
    listManagedWorktrees(
      repoSelector: undefined,
      limit: number
    ): Promise<{ worktrees: readonly { path: string }[] }>
    listRetiredWorktreeNames(repoSelector: string): Promise<{
      retiredNamesByRepo: Record<string, readonly string[]>
      retiredNameTiersByRepo: Record<string, number>
    }>
  },
  repoSelector: string,
  name: string | undefined
): Promise<{ name: string; nameWasGenerated?: true }> {
  if (name) {
    return { name }
  }
  // Live names dedupe across projects like the sidebar's; retired names only within this one.
  const [listed, retired] = await Promise.all([
    runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER),
    runtime.listRetiredWorktreeNames(repoSelector)
  ])
  const generated = suggestCreatureNameForPaths(
    listed.worktrees.map((worktree) => worktree.path),
    undefined,
    {
      names: Object.values(retired.retiredNamesByRepo).flat(),
      exhaustedTiers: Math.max(0, ...Object.values(retired.retiredNameTiersByRepo))
    }
  )
  return { name: generated, nameWasGenerated: true }
}

/**
 * The base a workflow approved for this dispatch's workstream in the repo the worker is created in,
 * or undefined when the dispatch's run belongs to no workstream or the workstream approved none.
 */
export async function resolveWorkstreamWorkerBase(args: {
  runtime: Pick<QuirkyRuntimeService, 'showRepo'>
  db: OrchestrationDb
  dispatchId: string
  repoSelector: string
}): Promise<string | undefined> {
  const hooks = getWorkstreamWorkerHooks()
  if (!hooks.workerBaseFor) {
    return undefined
  }
  const runId = args.db.getDispatchContextById(args.dispatchId)?.run_id
  const workstream = runId ? hooks.workstreamForRun(runId) : null
  if (!workstream) {
    return undefined
  }
  const repo = await args.runtime.showRepo(args.repoSelector)
  return hooks.workerBaseFor(workstream.workstreamId, repo.id) ?? undefined
}

export async function createWorkerWorktree(args: {
  runtime: QuirkyRuntimeService
  db: OrchestrationDb
  dispatchId: string
  source: WorkerCreationSource
  params: {
    name?: string
    baseBranch?: string
    displayName?: string
    comment?: string
    setup?: 'run' | 'skip' | 'inherit'
    from: string
  }
  /** Names the new worktree's branch; absent leaves the host to derive it from `params.name`. */
  branch?: string
  /** A base the workstream approved; it wins over `params.baseBranch`. */
  workerBase?: string
  agent: TuiAgent
  /** False for a structured worker: the session is created for the worktree afterwards, so the
   *  worktree must not be created agent-first. Setup and default tabs still run; what is skipped
   *  is the startup agent terminal and, with it, the TUI trust write — which a structured session
   *  does not need, since the trust preset exists so a PTY agent's menu does not eat the first
   *  bracketed paste. The renderer's own structured worktree create skips both the same way. */
  withAgentTerminal: boolean
  promisedAgentChat?: boolean
  onWorkspaceCreated?: (worktreeId: string) => void
  launchPreferences?: AgentLaunchPreferences
  effects: WorkerEffect[]
}): Promise<{
  worktree: Awaited<ReturnType<QuirkyRuntimeService['showManagedWorktree']>>
  terminalHandle: string | undefined
  setupReceipt: WorkerSetupReceipt
}> {
  const { runtime, db, dispatchId, source, params, effects } = args
  const setupDecision = resolveWorkerSetupDecision(params.setup)
  db.recordWorkerStage({ dispatchId, stage: 'worktree_creating', effects })
  const created = await runtime.createManagedWorktree({
    repoSelector: source.repoSelector,
    ...(await resolveWorkerWorktreeName(runtime, source.repoSelector, params.name)),
    baseBranch: args.workerBase ?? params.baseBranch,
    ...(args.branch ? { branchNameOverride: args.branch } : {}),
    displayName: params.displayName,
    ...(params.displayName !== undefined ? { displayNameKind: 'user' as const } : {}),
    comment: params.comment,
    // setupDecision runs setup without the legacy runHooks activation side effect.
    runHooks: false,
    setupDecision,
    awaitTerminalProvisioning: true,
    observeSetupCompletion: true,
    createdWithAgent: args.agent,
    ...(args.promisedAgentChat ? { promisedAgentChat: true } : {}),
    ...(args.onWorkspaceCreated ? { onWorkspaceCreated: args.onWorkspaceCreated } : {}),
    ...(args.withAgentTerminal
      ? {
          startupAgent: args.agent,
          startupLaunchSource: 'orchestration',
          ...(args.launchPreferences ? { startupLaunchPreferences: args.launchPreferences } : {})
        }
      : {}),
    activate: false,
    lineage: {
      parentWorktree: source.parentWorktreeId,
      noParent: source.parentWorktreeId === undefined,
      callerTerminalHandle: params.from
    }
  })
  const terminalHandle = created.startupTerminal?.handle
  effects.push({
    kind: 'worktree',
    action: source.parentWorktreeId ? 'created_child' : 'created_top_level',
    id: created.worktree.id,
    name: created.worktree.displayName
  })
  db.recordWorkerStage({
    dispatchId,
    stage: 'worktree_created',
    worktreeId: created.worktree.id,
    effects,
    residualResources: effects
  })
  const setupReceipt = {
    requested: setupDecision,
    effective: setupDecision,
    source: params.setup ? 'explicit_request' : 'orchestration_default',
    hookFound: created.setupReceipt?.hookFound ?? false,
    startupPolicy: created.setupReceipt?.startupPolicy ?? 'start-immediately',
    state: created.setupReceipt?.state ?? 'not_configured'
  }
  if (args.withAgentTerminal && !terminalHandle) {
    throw new Error(created.warning ?? 'Agent-first worktree creation returned no terminal.')
  }
  const listed = await runtime.listTerminals(`id:${created.worktree.id}`, undefined, {
    includeVisualLayouts: false
  })
  const setupTerminalHandle = created.setupReceipt?.terminalHandle
  for (const terminal of listed.terminals) {
    effects.push({
      kind: 'terminal',
      role:
        terminal.handle === terminalHandle
          ? 'agent'
          : terminal.handle === setupTerminalHandle
            ? 'setup'
            : 'configured_tab',
      // Every terminal listed here — the agent terminal included — was created by this call's
      // agent-first worktree creation. The old 'reused_agent_terminal' verb on the agent row
      // conflated the role test with a lifecycle claim and misdiagnosed at least one incident.
      action: 'created',
      id: terminal.handle,
      tabId: terminal.tabId,
      leafId: terminal.leafId
    })
  }
  const setupTerminal = effects.find(
    (effect) => effect.kind === 'terminal' && effect.role === 'setup'
  )
  effects.push({
    kind: 'setup',
    action: setupDecision,
    requested: setupReceipt.requested,
    effective: setupReceipt.effective,
    source: setupReceipt.source,
    hookFound: setupReceipt.hookFound,
    startupPolicy: setupReceipt.startupPolicy,
    state: setupReceipt.state,
    terminalId: setupTerminalHandle ?? setupTerminal?.id
  })
  return {
    worktree: created.worktree as Awaited<ReturnType<QuirkyRuntimeService['showManagedWorktree']>>,
    terminalHandle,
    setupReceipt
  }
}
