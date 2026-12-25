import { agentUsageSampleSchema, type AgentUsageSample } from '../../shared/plugins/agent-usage'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { usageSessionId } from '../../packages/plugin-sdk/agent-usage'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { AgentUsagePort } from './plugin-agent-usage'
import { operationDigest } from './plugin-workflow-store'

/** Counts live structured agent sessions currently bound to a workspace key. */
export function countActiveWorkspaceSessions(workspaceId: string): number {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return 0
  }
  return host.deps.store.listRecords().filter((record) => {
    if (record.sleptAt || record.lease.deathEvidence) {
      return false
    }
    const key =
      record.location.workspaceKind === 'folder'
        ? `folder:${record.location.workspaceId}`
        : `worktree:${record.location.workspaceId}`
    return key === workspaceId
  }).length
}

/** Reads durable turn-level session costs directly from host agent session journals. */
export function agentUsageOwner(
  runtime: Pick<QuirkyRuntimeService, 'listProjects'>
): AgentUsagePort {
  return {
    async listProjectSamples(projectKey: string): Promise<AgentUsageSample[]> {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return []
      }
      const projects = projectKey.startsWith('project:') ? runtime.listProjects() : undefined
      const matching = host.deps.store.listRecords().filter((record) => {
        const { location } = record
        if (location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
          return false
        }
        if (location.workspaceKind === 'folder') {
          return `folder:${location.workspaceId}` === projectKey
        }
        const repoId = getRepoIdFromWorktreeId(location.workspaceId)
        if (!projects) {
          return repoId === projectKey
        }
        const owners = projects.filter((p) => p.sourceRepoIds.includes(repoId))
        return owners.length === 1 && `project:${owners[0]!.id}` === projectKey
      })

      const samples: AgentUsageSample[] = []
      for (const record of matching) {
        const snapshot = await host.journalSnapshot(record.sessionId)
        if (!snapshot) {
          continue
        }
        const workspaceId =
          record.location.workspaceKind === 'folder'
            ? `folder:${record.location.workspaceId}`
            : `worktree:${record.location.workspaceId}`
        const sessionKey = usageSessionId(projectKey, record.sessionId)
        for (const item of snapshot.items) {
          const turn = readAgentJournalTurn(item.body)
          const cost = turn?.contextUsage?.sessionCost
          if (!cost) {
            continue
          }
          const sampleId = operationDigest([projectKey, record.sessionId, item.itemId])
          const micros = Number.isFinite(cost.usd) ? String(Math.round(cost.usd * 1_000_000)) : null
          samples.push(
            agentUsageSampleSchema.parse({
              sampleId,
              cursor: sampleId,
              sessionId: sessionKey,
              projectKey,
              workspaceId,
              agent: record.provider ?? null,
              model: null,
              revision: item.revision,
              capturedAt: Math.max(0, Math.floor(cost.capturedAt)),
              micros,
              currency: micros === null ? null : 'USD',
              quality: micros === null ? 'unavailable' : cost.quality ? 'estimated' : 'reported'
            })
          )
        }
      }
      return samples.sort(
        (a, b) => a.capturedAt - b.capturedAt || a.sampleId.localeCompare(b.sampleId)
      )
    }
  }
}
