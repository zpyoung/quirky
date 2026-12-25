import {
  agentUsageChangesParams,
  agentUsageChangesResult,
  agentUsageSessionParams,
  agentUsageSessionResult,
  type AgentUsageChangesResult,
  type AgentUsageSample,
  type AgentUsageSessionResult
} from '../../shared/plugins/agent-usage'
import { isCompleteQuality } from '../../packages/plugin-sdk/budget-reservations'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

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
      : samples.every(({ quality }) => isCompleteQuality(quality))
        ? 'complete'
        : 'partial'
  return agentUsageSessionResult.parse({
    sessionId: query.sessionId,
    samples,
    coverage
  })
}

export function dispatchScopedAgentUsage(
  plugin: ValidDiscoveredPlugin,
  method: 'agentUsage.changes' | 'agentUsage.session',
  input: unknown,
  port: AgentUsagePort | undefined,
  check: () => void
) {
  return method === 'agentUsage.changes'
    ? readScopedAgentUsageChanges(plugin, input, port, check)
    : readScopedAgentUsageSession(plugin, input, port, check)
}
