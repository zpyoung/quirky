import { forgetCachedRuntimeHostDetails } from '@/components/settings/use-runtime-environment-catalog'
import { useAppStore } from '@/store'
import type { ManagedQuirkydPreloadApi } from '../../../src/preload/api/managed-quirkyd-api'
import {
  RUNTIME_PROTOCOL_VERSION,
  MIN_COMPATIBLE_RUNTIME_SERVER_VERSION
} from '../../../src/shared/protocol-version'
import {
  QUIRKYD_RECOVERY_CHANGED_STATE_CODE,
  type QuirkydManagedRuntimeStatus
} from '../../../src/shared/quirkyd-managed-runtime'
import type { PublicKnownRuntimeEnvironment } from '../../../src/shared/runtime-environments'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../src/shared/runtime-types'
import { replaceProperty, type SetupSession, type SetupApi } from '../Setup/setup-data'
import { buildHost, storyPairingLink } from './host-data'

export const catalogServer: PublicKnownRuntimeEnvironment = {
  id: 'story-server',
  name: 'Studio server',
  createdAt: 1,
  updatedAt: 1,
  runtimeId: 'story-runtime',
  lastUsedAt: null,
  source: 'manual',
  preferredEndpointId: 'direct',
  endpoints: [
    {
      id: 'direct',
      kind: 'websocket',
      label: 'Studio Wi-Fi',
      endpoint: 'wss://studio.example.invalid'
    }
  ]
}

export const studioAccessLink = storyPairingLink('wss://studio.example.invalid', 'runtime')

const studioRuntimeStatus: RuntimeStatus = {
  runtimeId: 'story-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  machineName: 'Workshop',
  hostPlatform: 'linux',
  appVersion: '2026.12.29',
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_SERVER_VERSION
}

export function serverSession(
  mode:
    | 'empty'
    | 'ready'
    | 'offline'
    | 'checking'
    | 'pair-retry'
    | 'deploy-empty'
    | 'deploying'
    | 'managed-update'
    | 'managed-rollback'
    | 'managed-recovery'
    | 'managed-snapshot-recovery'
): SetupSession {
  const managedServer: PublicKnownRuntimeEnvironment = {
    ...catalogServer,
    connectionDependency: 'ssh-tunnel',
    quirkydDeployment: {
      sshTargetId: buildHost.id,
      sshTargetGeneration: 1,
      localPort: 6768,
      remotePort: 6768
    },
    endpoints: [
      { id: 'direct', kind: 'websocket', label: 'SSH tunnel', endpoint: 'ws://127.0.0.1:6768' }
    ]
  }
  const savedManaged =
    mode === 'managed-update' ||
    mode === 'managed-rollback' ||
    mode === 'managed-recovery' ||
    mode === 'managed-snapshot-recovery'
  const managed = savedManaged || mode === 'deploy-empty' || mode === 'deploying'
  let environments = savedManaged
    ? [managedServer]
    : mode === 'empty' || mode === 'pair-retry' || managed
      ? []
      : [catalogServer]
  const incumbent = '2026.12.28'
  const candidate = '2026.12.29'
  let recovery: QuirkydManagedRuntimeStatus['recovery'] =
    mode === 'managed-recovery'
      ? {
          operation: 'rollback',
          phase: 'rollback-state-restored',
          version: incumbent,
          startedAt: '2026-12-29T09:30:00.000Z'
        }
      : mode === 'managed-snapshot-recovery'
        ? {
            operation: 'activate',
            phase: 'candidate-ready',
            version: candidate,
            startedAt: '2026-12-29T09:30:00.000Z'
          }
        : null
  let activeVersion = recovery ? null : mode === 'managed-rollback' ? candidate : incumbent
  let previousVersion =
    mode === 'managed-rollback' || mode === 'managed-recovery' ? incumbent : null
  let pairingAttempts = 0
  const status = (): Promise<RuntimeRpcResponse<RuntimeStatus>> => {
    if (mode === 'checking') {
      return new Promise(() => {})
    }
    if (mode === 'offline') {
      return Promise.reject(new Error('Studio server is not responding'))
    }
    return Promise.resolve({
      id: 'story-status',
      ok: true,
      _meta: { runtimeId: studioRuntimeStatus.runtimeId },
      result: studioRuntimeStatus
    })
  }
  const runtimeEnvironments: NonNullable<SetupApi['runtimeEnvironments']> = {
    list: async () => environments,
    verifyAndAddFromPairingCode: async ({ name }) => {
      if (mode === 'pair-retry' && pairingAttempts++ === 0) {
        return { ok: false, kind: 'host-unreachable', message: 'Studio server is not responding' }
      }
      const environment = { ...catalogServer, name }
      environments = [environment]
      return { ok: true, environment, runtimeStatus: studioRuntimeStatus }
    },
    getStatus: status,
    connect: status,
    disconnect: async () => ({ disconnected: catalogServer }),
    remove: async () => {
      environments = []
      return { removed: catalogServer }
    }
  }
  const managedQuirkyd: Pick<
    ManagedQuirkydPreloadApi,
    'deploy' | 'getStatus' | 'update' | 'rollback' | 'recover'
  > = {
    deploy: () => new Promise(() => {}),
    getStatus: async () => ({
      environmentId: managedServer.id,
      sshTargetId: buildHost.id,
      activeVersion,
      previousVersion,
      activatedAt: activeVersion ? `${activeVersion.replaceAll('.', '-')}T09:30:00.000Z` : null,
      rollbackAvailable: !recovery && previousVersion !== null,
      recovery,
      deferredUpdate: null,
      terminals: { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: 1 },
      availableUpdate: !recovery && activeVersion !== candidate ? candidate : null
    }),
    update: async () => {
      if (activeVersion !== candidate) {
        previousVersion = activeVersion
        activeVersion = candidate
      }
      return { outcome: 'updated', environment: managedServer, activeVersion }
    },
    rollback: async () => {
      if (!previousVersion || recovery) {
        return {
          outcome: 'refused',
          code: 'quirkyd_rollback_no_previous',
          reason: 'No rollback is available'
        }
      }
      const discarded = activeVersion ? [activeVersion] : []
      activeVersion = previousVersion
      previousVersion = null
      return { outcome: 'rolled-back', environment: managedServer, activeVersion, discarded }
    },
    recover: async ({ acceptChangedState }) => {
      if (!recovery) {
        return { outcome: 'none' }
      }
      if (mode === 'managed-snapshot-recovery' && !acceptChangedState) {
        return {
          outcome: 'refused',
          verdict: 'unverifiable',
          code: QUIRKYD_RECOVERY_CHANGED_STATE_CODE,
          reason: 'The interrupted update changed server state'
        }
      }
      const resolution = recovery.operation === 'rollback' ? 'committed' : 'restored-incumbent'
      recovery = null
      activeVersion = incumbent
      previousVersion = null
      return { outcome: 'recovered', resolution, environment: managedServer, activeVersion }
    }
  }
  return {
    api: {
      ephemeralVm: { listRuntimes: async () => [] },
      runtimeEnvironments,
      ...(managed
        ? { ssh: { listTargets: async () => (mode === 'deploy-empty' ? [] : [buildHost]) } }
        : {})
    },
    store: {
      runtimeEnvironments: [],
      runtimeEnvironmentCatalogHydrated: true,
      remoteServerUpdates: new Map(),
      remoteServerUpdatesRunning: false,
      readRuntimeHostStatusSnapshots: async () => {},
      runtimeStatusByEnvironmentId: new Map(),
      setRuntimeEnvironments: (next) => useAppStore.setState({ runtimeEnvironments: [...next] }),
      refreshRemoteServerUpdates: async () => {},
      setRemoteServerUpdateDialogOpen: () => {},
      fetchRuntimeEnvironmentRepos: async () => [],
      fetchWorktreeLineage: async () => {}
    },
    prepare: () => {
      forgetCachedRuntimeHostDetails(catalogServer.id)
      const restoreManaged = managed
        ? replaceProperty(runtimeEnvironments, 'managedQuirkyd', managedQuirkyd)
        : undefined
      return () => {
        forgetCachedRuntimeHostDetails(catalogServer.id)
        restoreManaged?.()
      }
    }
  }
}
