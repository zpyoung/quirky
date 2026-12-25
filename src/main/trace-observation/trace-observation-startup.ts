import { join } from 'node:path'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { getFolderWorkspaceHostId } from '../../shared/folder-workspace-execution-host'
import type { Store } from '../persistence'
import { getProfileUserDataPath } from '../quirky-profiles/profile-storage-paths'
import { loadHostDescriptor, loadOrCreateHostInstallationId } from '../runtime/host-descriptor'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { TraceProjectCatalog } from './trace-session-scope'
import { trajectdbTraceExport } from '../trajectory-store/trajectdb-trace-export'
import { trajectoryStoreOwner } from '../trajectory-store/trajectory-store-host'
import { TraceObservationService } from './trace-observation-service'

const services = new WeakMap<QuirkyRuntimeService, TraceObservationService>()

export function getTraceObservation(
  runtime: QuirkyRuntimeService
): TraceObservationService | undefined {
  return services.get(runtime)
}

export function setTraceObservation(
  runtime: QuirkyRuntimeService,
  service: TraceObservationService
): void {
  services.set(runtime, service)
}

async function localCatalog(
  runtime: QuirkyRuntimeService,
  store: Store
): Promise<TraceProjectCatalog> {
  const local = new Set(
    runtime
      .listRepos()
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map(({ id }) => id)
  )
  const groups = store.getProjectGroups()
  return {
    projects: store
      .getProjects()
      .filter((project) => project.sourceRepoIds.some((id) => local.has(id))),
    folders: store
      .getFolderWorkspaces()
      .filter((folder) => getFolderWorkspaceHostId(folder, groups) === LOCAL_EXECUTION_HOST_ID),
    worktrees: (await runtime.listPluginWorkspaceIdentities()).filter(({ repoId }) =>
      local.has(repoId)
    )
  }
}

/** A copied data folder brings its installation ID along, so consent needs the machine too. */
async function consentHost(userDataPath: string): Promise<string> {
  const host = await loadHostDescriptor(userDataPath)
  if (!host) {
    throw new Error('host_identity_unavailable')
  }
  return host.machineBinding ?? host.installationId
}

/**
 * Desktop main and each quirkyd observe only the projects whose files are on their own machine.
 * Observe is opt-in, so a failure here never blocks app readiness.
 */
export function startTraceObservation(
  runtime: QuirkyRuntimeService,
  store: Store
): TraceObservationService | null {
  try {
    const service = new TraceObservationService({
      directory: join(store.getProfileStorageDirectory(), 'trace-observation'),
      hostId: () => loadOrCreateHostInstallationId(getProfileUserDataPath()),
      consentHost: () => consentHost(getProfileUserDataPath()),
      catalog: () => localCatalog(runtime, store)
    })
    // Opens nothing by itself: it asks for the store once a grant names it.
    service.connectStore(trajectdbTraceExport(trajectoryStoreOwner))
    setTraceObservation(runtime, service)
    void service.start()
    return service
  } catch {
    console.warn('[trace-observation] did not start')
    return null
  }
}
