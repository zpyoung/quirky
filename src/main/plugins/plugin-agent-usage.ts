import {
  agentUsageChangesParams,
  agentUsageChangesResult,
  agentUsageSampleSchema,
  agentUsageSessionParams,
  agentUsageSessionResult,
  type AgentUsageChangesResult,
  type AgentUsageSample,
  type AgentUsageSessionResult
} from '../../shared/plugins/agent-usage'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { operationDigest } from './plugin-workflow-store'

export type AgentUsagePort = {
  listProjectSamples(projectKey: string): Promise<AgentUsageSample[]>
}

function hasUsageGrant(plugin: ValidDiscoveredPlugin, projectKey: string): boolean {
  return (
    plugin.manifest.requires?.agentUsage === 1 &&
    plugin.manifest.requires.projects === 1 &&
    plugin.manifest.requires.invocation === 1 &&
    plugin.manifest.capabilities.some((c) => c.kind === 'projects:read') &&
    plugin.manifest.capabilities.some((c) => c.kind === 'agentUsage:read') &&
    !!plugin.projectScopes?.includes(projectKey)
  )
}

function sortSamples(samples: AgentUsageSample[]): AgentUsageSample[] {
  return [...samples].sort(
    (a, b) => a.capturedAt - b.capturedAt || a.sampleId.localeCompare(b.sampleId)
  )
}

/** Returns paged session usage/cost samples for an approved project via resumable cursor. */
export async function readScopedAgentUsageChanges(
  plugin: ValidDiscoveredPlugin,
  input: unknown,
  port: AgentUsagePort | undefined,
  check: () => void
): Promise<AgentUsageChangesResult> {
  const query = agentUsageChangesParams.parse(input)
  if (!port) {
    throw new Error('unsupported_contract')
  }
  if (!hasUsageGrant(plugin, query.projectKey)) {
    throw new Error('scope_denied')
  }
  const ordered = sortSamples(await port.listProjectSamples(query.projectKey))
  check()
  const offset =
    query.cursor === undefined ? 0 : ordered.findIndex((item) => item.cursor === query.cursor) + 1
  if (query.cursor !== undefined && offset === 0) {
    throw new Error('cursor_expired')
  }
  const items = ordered.slice(offset, offset + query.limit)
  return agentUsageChangesResult.parse({
    items,
    cursor: offset + items.length < ordered.length ? (items.at(-1)?.cursor ?? null) : null
  })
}

/** Returns all usage samples recorded for a single session in an approved project. */
export async function readScopedAgentUsageSession(
  plugin: ValidDiscoveredPlugin,
  input: unknown,
  port: AgentUsagePort | undefined,
  check: () => void
): Promise<AgentUsageSessionResult> {
  const query = agentUsageSessionParams.parse(input)
  if (!port) {
    throw new Error('unsupported_contract')
  }
  if (!hasUsageGrant(plugin, query.projectKey)) {
    throw new Error('scope_denied')
  }
  const ordered = sortSamples(await port.listProjectSamples(query.projectKey)).filter(
    (item) => item.sessionId === query.sessionId
  )
  check()
  const samples = ordered.slice(-500)
  const coverage =
    samples.length === 0
      ? 'unavailable'
      : samples.every((item) => item.quality === 'reported')
        ? 'complete'
        : 'partial'
  return agentUsageSessionResult.parse({
    sessionId: query.sessionId,
    samples,
    coverage
  })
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
        const sessionKey = operationDigest([projectKey, record.sessionId])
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
              quality: micros === null ? 'unavailable' : 'reported'
            })
          )
        }
      }
      return sortSamples(samples)
    }
  }
}
