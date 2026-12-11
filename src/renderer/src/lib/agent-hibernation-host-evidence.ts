import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import { toRuntimeWorktreeSelector } from '@/runtime/runtime-worktree-selector'
import { isRemoteRuntimePtyId } from '../../../shared/remote-runtime-pty-id'
import type {
  RuntimeTerminalListResult,
  RuntimeTerminalSummary,
  TerminalAttention
} from '../../../shared/runtime-terminal-contracts'
import { getEntryTabId } from './agent-hibernation-pane-eligibility'
import type { AgentHibernationPlannerSnapshot } from './agent-hibernation-planner-snapshot'
import { toAgentHibernationRuntimeOwner } from './agent-hibernation-runtime-owner'
import { resolveTerminalPtyOwner } from './terminal-worktree-route'

export function resolveAgentHibernationRuntimeOwner(state: AppState, worktreeId: string) {
  const tabs = state.tabsByWorktree[worktreeId] ?? []
  const ptyIds = tabs.flatMap((tab) => state.ptyIdsByTabId[tab.id] ?? [])
  return toAgentHibernationRuntimeOwner(resolveTerminalPtyOwner(state, worktreeId), ptyIds)
}

/** `null` means the runtime must confirm liveness but its identity is unresolved. */
function getRuntimeTargets(state: AppState, worktreeId?: string): Map<string, string | null> {
  const targets = new Map<string, string | null>()
  const worktreeIds = worktreeId ? [worktreeId] : Object.keys(state.tabsByWorktree)
  for (const id of worktreeIds) {
    if (!state.tabsByWorktree[id]?.length) {
      continue
    }
    const owner = resolveAgentHibernationRuntimeOwner(state, id)
    if (owner.kind !== 'non-runtime') {
      targets.set(id, owner.kind === 'runtime' ? owner.environmentId : null)
    }
  }
  return targets
}

function getTypedRuntimePtyId(terminal: RuntimeTerminalSummary): string | null {
  if (terminal.ptyId) {
    return terminal.ptyId
  }
  if (terminal.tabId.startsWith('pty:') && terminal.tabId === terminal.leafId) {
    return terminal.tabId.slice('pty:'.length) || null
  }
  return null
}

type WorkspaceEvidence = {
  livePtyIds: string[]
  attentionByPtyId: Map<string, TerminalAttention>
  clockOffset: number
  pairingRevision: number | undefined
}

async function getWorkspaceEvidence(
  worktreeId: string,
  environmentId: string
): Promise<WorkspaceEvidence | null> {
  try {
    const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
    const result = await callRuntimeRpc<RuntimeTerminalListResult>(
      { kind: 'environment', environmentId },
      'terminal.list',
      {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        limit: 10_000,
        requireFreshPtyLiveness: true,
        includeVisualLayouts: false,
        includePreview: false,
        includeAttention: true
      },
      { timeoutMs: 10_000 }
    )
    const clockOffset =
      result.attentionObservedAt === undefined ? 0 : Date.now() - result.attentionObservedAt
    if (result.truncated) {
      return null
    }
    const ids = new Set<string>()
    const attentionByPtyId = new Map<string, TerminalAttention>()
    for (const terminal of result.terminals) {
      if (!terminal.connected || terminal.worktreeId !== worktreeId) {
        continue
      }
      const ptyId = getTypedRuntimePtyId(terminal)
      if (ptyId) {
        ids.add(ptyId)
        if (terminal.attention) {
          attentionByPtyId.set(ptyId, terminal.attention)
        }
      }
    }
    return { livePtyIds: [...ids].sort(), attentionByPtyId, clockOffset, pairingRevision }
  } catch {
    return null
  }
}

async function getLocalAttention(ids: string[]): Promise<Map<string, TerminalAttention>> {
  const attention = new Map<string, TerminalAttention>()
  const readAttention = window.api.pty?.getAttention
  const batchSize = 512
  if (!readAttention || ids.length === 0) {
    return attention
  }
  try {
    for (let index = 0; index < ids.length; index += batchSize) {
      for (const { id, attention: pty } of await readAttention(
        ids.slice(index, index + batchSize)
      )) {
        attention.set(id, pty)
      }
    }
  } catch {
    // Older preload/main pairs can lack the attention IPC.
  }
  return attention
}

export async function collectAgentHibernationHostEvidence(state: AppState, worktreeId?: string) {
  const targets = getRuntimeTargets(state, worktreeId)
  const completedTabIds = new Set<string>()
  const localPtyIds = new Set<string>()
  const canReadLocalAttention = Boolean(window.api.pty?.getAttention)
  if (targets.size > 0 || canReadLocalAttention) {
    for (const entry of Object.values(state.agentStatusByPaneKey)) {
      const tabId = entry?.state === 'done' ? getEntryTabId(entry) : null
      if (!tabId) {
        continue
      }
      completedTabIds.add(tabId)
      if (!canReadLocalAttention) {
        continue
      }
      const owner = entry?.worktreeId
      if (owner && ((worktreeId !== undefined && owner !== worktreeId) || targets.has(owner))) {
        continue
      }
      for (const id of state.ptyIdsByTabId[tabId] ?? []) {
        if (!isRemoteRuntimePtyId(id)) {
          localPtyIds.add(id)
        }
      }
    }
  }
  const evidenceByWorktree = new Map<string, WorkspaceEvidence>()
  const [localAttentionByPtyId] = await Promise.all([
    getLocalAttention([...localPtyIds]),
    Promise.all(
      [...targets].map(async ([id, environmentId]) => {
        if (environmentId && state.tabsByWorktree[id]?.some((tab) => completedTabIds.has(tab.id))) {
          const evidence = await getWorkspaceEvidence(id, environmentId)
          if (evidence) {
            evidenceByWorktree.set(id, evidence)
          }
        }
      })
    )
  ])
  return { targets, evidenceByWorktree, localAttentionByPtyId }
}

export function matchAgentHibernationHostEvidence(
  state: AppState,
  sample: Awaited<ReturnType<typeof collectAgentHibernationHostEvidence>>,
  worktreeId?: string
): Pick<
  AgentHibernationPlannerSnapshot,
  'runtimeLivePtyIdsByWorktreeId' | 'runtimeLivenessRequiredWorktreeIds' | 'terminalAttention'
> {
  const freshTargets = getRuntimeTargets(state, worktreeId)
  const runtimeLivePtyIdsByWorktreeId: Record<string, string[]> = {}
  const ownHostByWorktree = new Map<string, WorkspaceEvidence>()
  for (const [id, evidence] of sample.evidenceByWorktree) {
    const environmentId = freshTargets.get(id)
    if (
      environmentId &&
      sample.targets.get(id) === environmentId &&
      getRuntimeEnvironmentRevision(environmentId) === evidence.pairingRevision
    ) {
      runtimeLivePtyIdsByWorktreeId[id] = evidence.livePtyIds
      ownHostByWorktree.set(id, evidence)
    }
  }
  return {
    runtimeLivePtyIdsByWorktreeId,
    runtimeLivenessRequiredWorktreeIds: [
      ...new Set([...sample.targets.keys(), ...freshTargets.keys()])
    ],
    terminalAttention: (id, ptyId, runtimePtyId) => {
      if (freshTargets.has(id)) {
        const evidence = ownHostByWorktree.get(id)
        const attention = evidence?.attentionByPtyId.get(runtimePtyId)
        return attention && evidence ? { attention, clockOffset: evidence.clockOffset } : undefined
      }
      const attention = sample.localAttentionByPtyId.get(ptyId)
      return attention ? { attention, clockOffset: 0 } : undefined
    }
  }
}
