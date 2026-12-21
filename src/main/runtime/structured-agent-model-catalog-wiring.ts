import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createAgentModelCatalogFilePersistence } from '../native-chat/agent-model-catalog/agent-model-catalog-persistence'
import {
  createAgentModelCatalogService,
  type AgentModelCatalogService,
  type AgentModelCatalogServiceDeps
} from '../native-chat/agent-model-catalog/agent-model-catalog-service'
import {
  agentReadsProjectModelConfig,
  workspaceMayOverrideDefaultModel
} from '../native-chat/agent-model-catalog/agent-project-model-override'
import type { AgentModelCatalogProbe } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { AgentSessionRecordStore } from './agent-session-record-store'
import type {
  StructuredAgentModelCatalogContext,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registrations'
import type { StructuredAgentRoster } from './structured-agent-roster'
import type { StructuredAgentRegistry } from '../native-chat/agent-session-wire/structured-agent-registry'
import { agentDrivesSession } from '../native-chat/agent-session-wire/structured-agent-session-provider-support'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'

// The store is process-global; hydrate it from disk at most once per process.
let persistenceAttached = false

export async function attachAgentModelCatalogPersistenceOnce(
  stateDirectory: string
): Promise<void> {
  if (persistenceAttached) {
    return
  }
  persistenceAttached = true
  try {
    await agentModelCatalogStore.attachPersistence(
      createAgentModelCatalogFilePersistence(stateDirectory)
    )
  } catch {
    // A missing or unreadable file only costs the warm start.
  }
}

type CatalogRegistration = Pick<StructuredAgentRuntimeRegistration, 'definition' | 'modelCatalog'>

/** What the catalog service learns from the roster's registrations. */
export function registeredModelCatalogDiscovery(
  registrations: readonly CatalogRegistration[],
  context: StructuredAgentModelCatalogContext
): {
  probes: Record<string, AgentModelCatalogProbe>
  listingNamesConfiguredModel: Set<string>
  listsInChatFolder: Set<string>
} {
  const probes: Record<string, AgentModelCatalogProbe> = {}
  const listingNamesConfiguredModel = new Set<string>()
  const listsInChatFolder = new Set<string>()
  for (const registration of registrations) {
    const { agent } = registration.definition
    const discovery = registration.modelCatalog(context)
    if (discovery.kind === 'probe') {
      probes[agent] = discovery.probe
      if (discovery.listingNamesConfiguredModel) {
        listingNamesConfiguredModel.add(agent)
      }
      if (discovery.listsInChatFolder) {
        listsInChatFolder.add(agent)
      }
    }
  }
  return { probes, listingNamesConfiguredModel, listsInChatFolder }
}

/** The discovery of the roster's registrations, rewritten in place as agents come and go: the
 *  catalog service keeps the same objects for its whole life. */
function followingModelCatalogDiscovery(
  roster: Pick<StructuredAgentRoster, 'registrations' | 'subscribe'>,
  context: StructuredAgentModelCatalogContext,
  onChange: () => void
): ReturnType<typeof registeredModelCatalogDiscovery> & { release: () => void } {
  const discovery = registeredModelCatalogDiscovery(roster.registrations(), context)
  const release = roster.subscribe(() => {
    const next = registeredModelCatalogDiscovery(roster.registrations(), context)
    for (const agent of Object.keys(discovery.probes)) {
      delete discovery.probes[agent]
    }
    Object.assign(discovery.probes, next.probes)
    for (const key of ['listingNamesConfiguredModel', 'listsInChatFolder'] as const) {
      discovery[key].clear()
      next[key].forEach((agent) => discovery[key].add(agent))
    }
    onChange()
  })
  return { ...discovery, release }
}

/**
 * The host-deps slice for the catalog surface: hydrates the store from disk
 * once, then builds the service — or nothing, when the runtime cannot name
 * the currently selected account, in which case every catalog read answers
 * `unknown` rather than guessing a key.
 */
export async function modelCatalogHostDeps(input: {
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'listRecords'>
  agents: Pick<StructuredAgentRegistry, 'definition'>
  roster: Pick<StructuredAgentRoster, 'registrations' | 'subscribe'>
  deps: StructuredAgentModelCatalogContext['deps']
  environment: StructuredAgentModelCatalogContext['environment']
}): Promise<{ modelCatalog?: AgentModelCatalogService }> {
  await attachAgentModelCatalogPersistenceOnce(input.deps.stateDirectory)
  const { deps } = input
  if (!deps.resolveAgentAccountHome) {
    return {}
  }
  let service: AgentModelCatalogService | undefined
  const { release, ...discovery } = followingModelCatalogDiscovery(
    input.roster,
    { deps, environment: input.environment },
    () => void service?.prewarm()
  )
  const modelCatalog = createAgentModelCatalogService({
    store: agentModelCatalogStore,
    getRecord: (sessionId) => input.store.getRecord(sessionId) ?? undefined,
    drivesRecord: (record) => agentDrivesSession(input.agents, record),
    resolveAccountHome: deps.resolveAgentAccountHome,
    recordWorkspacePath: async (record) =>
      record.launchDirectory ??
      (await deps.resolveWorkspacePath(record.location.workspaceId).catch(() => null)),
    agentReadsProjectModelConfig,
    workspaceMayOverrideDefaultModel,
    hasChatRecords: (agent) =>
      input.store.listRecords().some((record) => record.provider === agent),
    ...discovery
  })
  service = modelCatalog
  return {
    modelCatalog: {
      ...modelCatalog,
      stop: () => {
        release()
        modelCatalog.stop()
      }
    }
  }
}

/** The installed host lists what a changed account or agent setting made cold; with no host yet,
 *  its install lists everything anyway. */
export function prewarmStructuredAgentModelCatalogs(): void {
  void getStructuredAgentSessionHost()?.deps.modelCatalog?.prewarm()
}

// Re-exported so the runtime deps type can reference the resolver shape without
// importing the service module directly.
export type RuntimeAgentAccountHomeResolver = AgentModelCatalogServiceDeps['resolveAccountHome']
