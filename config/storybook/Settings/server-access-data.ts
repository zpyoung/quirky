import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { SshCredentialRequest } from '@/store/slices/ssh'
import {
  MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../src/shared/protocol-version'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdateInstallResult,
  type RemoteServerUpdaterSnapshot,
  type RemoteServerUpdateSupport
} from '../../../src/shared/remote-server-update'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../src/shared/runtime-types'
import type { SetupSession } from '../Setup/setup-data'
import { buildHost, storyPairingLink } from './host-data'
import { catalogServer, studioAccessLink } from './server-data'

export const repairServer = { ...catalogServer, id: 'story-repair-server' }
export const wrongServerLink = storyPairingLink('wss://render.example.invalid', 'runtime')

export function credentialSession(mode: 'verification' | 'key-queue'): SetupSession {
  const requests: SshCredentialRequest[] =
    mode === 'verification'
      ? [
          {
            requestId: 'story-verification',
            targetId: buildHost.id,
            kind: 'keyboard-interactive',
            detail: 'Verification response',
            echo: true
          }
        ]
      : [
          {
            requestId: 'story-first-key',
            targetId: buildHost.id,
            kind: 'passphrase',
            detail: '~/.ssh/story_build'
          },
          {
            requestId: 'story-second-key',
            targetId: buildHost.id,
            kind: 'passphrase',
            detail: '~/.ssh/story_deploy'
          }
        ]
  const pending = [...requests]
  return {
    store: {
      sshCredentialQueue: requests,
      sshTargetLabels: new Map([[buildHost.id, buildHost.label]])
    },
    api: {
      ssh: {
        submitCredential: async ({ requestId, value }) => {
          const request = pending[0]
          if (request?.requestId !== requestId || (request.kind === 'passphrase' && value === '')) {
            throw new Error('Unexpected fixture credential response')
          }
          pending.shift()
        }
      }
    },
    prepare: () => () => toast.dismiss()
  }
}

const oldVersion = '2026.12.28'
const newVersion = '2026.12.29'
const support: RemoteServerUpdateSupport = {
  automatic: true,
  installMode: 'interactive',
  reason: 'available'
}

function serverStatus(
  runtimeId: string,
  appVersion: string,
  liveTabCount = 0,
  liveLeafCount = 0
): RuntimeStatus {
  return {
    runtimeId,
    appVersion,
    liveTabCount,
    liveLeafCount,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    hostPlatform: 'linux',
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
    capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
    remoteUpdateSupport: support
  }
}

export function repairSession(): SetupSession {
  const runtimeStatus = serverStatus('story-repair-runtime', newVersion)
  const environment = { ...repairServer, runtimeId: runtimeStatus.runtimeId, updatedAt: 2 }
  return {
    api: {
      runtimeEnvironments: {
        repairFromPairingCode: async ({ selector, pairingCode }) => {
          if (selector !== repairServer.id) {
            throw new Error('Unknown fixture server')
          }
          if (pairingCode !== studioAccessLink) {
            return { ok: false, kind: 'different-server', message: 'Different fixture server' }
          }
          return { ok: true, environment, runtimeStatus }
        },
        getStatusSnapshots: async () => []
      }
    },
    prepare: () => () => toast.dismiss()
  }
}

function rpcResult<TResult>(runtimeId: string, result: TResult): RuntimeRpcResponse<TResult> {
  return { id: 'story-server-update', ok: true, _meta: { runtimeId }, result }
}

export function batchUpdateSession(): SetupSession {
  const renderServer = {
    ...catalogServer,
    id: 'story-render-server',
    name: 'Render server',
    runtimeId: 'story-render-runtime',
    endpoints: [
      {
        id: 'direct',
        kind: 'websocket' as const,
        label: 'Render LAN',
        endpoint: 'wss://render.example.invalid'
      }
    ]
  }
  const environments = [catalogServer, renderServer]
  const servers = new Map(
    environments.map((environment, index) => [
      environment.id,
      {
        status: serverStatus(
          environment.runtimeId ?? environment.id,
          oldVersion,
          index + 1,
          index + 2
        ),
        update: { state: 'idle' } as RemoteServerUpdaterSnapshot['status']
      }
    ])
  )
  function serverFor(selector: string) {
    const server = servers.get(selector)
    if (!server) {
      throw new Error(`Unknown fixture server: ${selector}`)
    }
    return server
  }
  return {
    store: {
      remoteServerUpdateDialogOpen: true,
      remoteServerUpdateCheckOptions: null,
      remoteServerUpdates: new Map(),
      remoteServerUpdatesChecking: false,
      remoteServerUpdatesRunning: false,
      remoteServerUpdatesLastCheckedAt: null,
      runtimeEnvironments: environments,
      // The standalone dialog does not own pairing revisions or other global catalog effects.
      setRuntimeEnvironments: (next) => useAppStore.setState({ runtimeEnvironments: [...next] })
    },
    api: {
      updater: { getVersion: async () => newVersion },
      runtimeEnvironments: {
        list: async () => environments,
        getStatus: async ({ selector }) => {
          const { status } = serverFor(selector)
          return rpcResult(status.runtimeId, status)
        },
        call: async ({ selector, method }) => {
          const server = serverFor(selector)
          const { runtimeId } = server.status
          switch (method) {
            case 'updater.getStatus':
              break
            case 'updater.check':
              server.update =
                server.status.appVersion === newVersion
                  ? { state: 'not-available' }
                  : { state: 'available', version: newVersion, changelog: null }
              break
            case 'updater.download':
              if (server.update.state !== 'available') {
                throw new Error('No fixture update to download')
              }
              server.update = { state: 'downloaded', version: newVersion }
              break
            case 'updater.install': {
              if (server.update.state !== 'downloaded') {
                throw new Error('No downloaded fixture update to install')
              }
              const install: RemoteServerUpdateInstallResult = {
                accepted: true,
                runtimeId,
                fromVersion: oldVersion,
                targetVersion: newVersion
              }
              server.status = serverStatus(`${runtimeId}-restarted`, newVersion)
              server.update = { state: 'idle' }
              return rpcResult(runtimeId, install)
            }
            default:
              throw new Error(`Unsupported fixture update action: ${method}`)
          }
          return rpcResult(runtimeId, {
            runtimeId,
            appVersion: server.status.appVersion ?? oldVersion,
            support,
            status: server.update
          } satisfies RemoteServerUpdaterSnapshot)
        }
      }
    }
  }
}
