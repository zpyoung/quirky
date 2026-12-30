import { createElement, useEffect, useState, type ReactNode } from 'react'
import QRCodeBrowser from 'qrcode/lib/browser'
import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import {
  getPairedMobileDevicesSnapshot,
  replacePairedMobileDevices
} from '@/components/mobile/paired-mobile-devices'
import { runtimePairingLinkCache } from '@/components/settings/runtime-pairing-link-state'
import { useAppStore } from '@/store'
import { Toaster, toast } from 'sonner'
import { PAIRING_OFFER_VERSION } from '../../../src/shared/pairing'
import type { RuntimeAccessGrant } from '../../../src/shared/runtime-access-grants'
import type { SshConnectionState, SshTarget } from '../../../src/shared/ssh-types'
import type { DeveloperPermissionState } from '../../../src/shared/developer-permissions-types'
import type { StoryEnvironment } from '../environment'
import {
  replaceProperty,
  setupSettings,
  updateSetupSettings,
  type SetupSession,
  type SetupApi
} from '../Setup/setup-data'

export function HostSettings({
  environment,
  session,
  children
}: {
  environment: StoryEnvironment
  session?: () => SetupSession
  children: ReactNode
}): ReactNode {
  const [ready, setReady] = useState(false)
  const [createSession] = useState(() => () => {
    const scoped = session?.()
    return {
      ...scoped,
      store: {
        settings: setupSettings(environment.theme),
        settingsSearchQuery: '',
        updateSettings: updateSetupSettings,
        updateSettingsOrThrow: updateSetupSettings,
        recordFeatureInteraction: async () => {},
        ...scoped?.store
      }
    } satisfies SetupSession
  })
  // Install before mounting production children; restore in the passive unmount cleanup.
  useEffect(() => {
    const { api, store, prepare } = createSession()
    const restoreFixture = prepare?.()
    const previous = useAppStore.getState()
    const restoreStore = Object.fromEntries(
      Object.entries(previous).filter(([key]) => Object.hasOwn(store, key))
    )
    const restoreApi = api ? installHostApi(api) : undefined
    useAppStore.setState(store)
    setReady(true)
    return () => {
      useAppStore.setState(restoreStore)
      restoreApi?.()
      toast.dismiss()
      restoreFixture?.()
    }
  }, [createSession])
  return ready
    ? createElement(
        ConfirmationDialogProvider,
        null,
        createElement(
          'div',
          { className: 'min-h-screen bg-background p-6 text-foreground' },
          createElement('div', { className: 'mx-auto max-w-4xl space-y-4' }, children),
          createElement(Toaster, { theme: environment.theme === 'light' ? 'light' : 'dark' })
        )
      )
    : null
}

function installHostApi(overrides: SetupApi): () => void {
  const previous = window.api
  const api = { ...previous }
  for (const key of Object.getOwnPropertyNames(overrides) as (keyof SetupApi)[]) {
    Object.defineProperty(api, key, {
      value: Object.defineProperties(
        { ...previous?.[key] },
        Object.getOwnPropertyDescriptors(overrides[key] ?? {})
      ),
      enumerable: true
    })
  }
  return replaceProperty(window, 'api', api)
}

export const buildHost: SshTarget = {
  id: 'story-build',
  label: 'Build workshop',
  host: 'build.example.invalid',
  port: 22,
  username: 'builder',
  source: 'manual'
}
const archiveHost: SshTarget = {
  id: 'story-archive',
  label: 'Archive NAS',
  host: 'archive.example.invalid',
  port: 2222,
  username: 'archives',
  source: 'ssh-config',
  configHost: 'archive'
}

export function sshSession(
  mode: 'empty' | 'ready' | 'unavailable' | 'syncing' | 'restore'
): SetupSession {
  let targets = mode === 'ready' ? [buildHost, archiveHost] : []
  let removed = mode === 'restore'
  const ssh: SetupApi['ssh'] = {
    listTargets: async () => {
      if (mode === 'unavailable') {
        throw new Error('Fixture host list unavailable')
      }
      return targets
    },
    listConfigHosts: async () => ({
      hosts: removed
        ? [
            {
              alias: 'archive',
              hostname: archiveHost.host,
              username: archiveHost.username,
              port: archiveHost.port,
              alreadyInQuirky: false,
              previouslyRemoved: true
            }
          ]
        : [],
      totalHostCount: removed ? 1 : 0,
      newHostCount: 0,
      matchCount: removed ? 1 : 0,
      hasMore: false
    }),
    importConfig: async (args) => {
      if (!args) {
        return { targets: [], repoReadoptions: [] }
      }
      if (mode === 'syncing') {
        return new Promise(() => {})
      }
      if (removed && !args.reAdopt) {
        return { targets: [], repoReadoptions: [] }
      }
      removed = false
      targets = [...targets.filter((target) => target.id !== archiveHost.id), archiveHost]
      return { targets: [archiveHost], repoReadoptions: [] }
    },
    addTarget: async ({ target }) => {
      const created: SshTarget = { ...target, id: 'story-new-host' }
      targets = [...targets, created]
      return { target: created, repoReadoptions: [] }
    },
    updateTarget: async ({ id, updates }) => {
      const previous = targets.find((target) => target.id === id)
      if (!previous) {
        throw new Error('Fixture host not found')
      }
      const next = { ...previous, ...updates }
      targets = targets.map((target) => (target.id === id ? next : target))
      return next
    },
    removeTarget: async ({ id }) => {
      targets = targets.filter((target) => target.id !== id)
    },
    checkRemoveTarget: async () => {},
    testConnection: async ({ targetId }) =>
      targetId === buildHost.id
        ? { success: true }
        : { success: false, error: 'Authentication refused by Archive NAS' },
    connect: async ({ targetId }) => {
      const state: SshConnectionState = {
        targetId,
        status: 'connected',
        error: null,
        reconnectAttempt: 0
      }
      useAppStore.setState(({ sshConnectionStates }) => ({
        sshConnectionStates: new Map(sshConnectionStates).set(targetId, state)
      }))
      return state
    },
    disconnect: async ({ targetId }) => {
      useAppStore.setState(({ sshConnectionStates }) => ({
        sshConnectionStates: new Map(sshConnectionStates).set(targetId, {
          targetId,
          status: 'disconnected',
          error: null,
          reconnectAttempt: 0
        })
      }))
    }
  }
  return {
    api: { ssh, runtimeEnvironments: {} },
    store: {
      repos: [],
      sshConnectionStates: new Map(),
      setSshTargetsMetadata: () => {},
      recordSshRepoReadoptions: () => {}
    }
  }
}

export function storyPairingLink(endpoint: string, scope: 'mobile' | 'runtime'): string {
  const offer = {
    v: PAIRING_OFFER_VERSION,
    endpoint,
    scope,
    deviceToken: 'fixture-token',
    publicKeyB64: 'Zml4dHVyZQ=='
  }
  const code = btoa(JSON.stringify(offer))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
  return `quirky://pair?code=${code}`
}

export function permissionSession(
  mode: 'mixed' | 'requesting' | 'retry' | 'attribution' | 'modules'
): SetupSession {
  let reads = 0
  const states: DeveloperPermissionState[] = [
    { id: 'microphone', status: 'not-determined' },
    { id: 'camera', status: 'restricted' },
    { id: 'full-disk-access', status: 'granted', terminalHostStatus: 'denied' },
    { id: 'local-network', status: 'ready' },
    { id: 'bluetooth', status: 'unsupported' }
  ]
  const api: SetupApi = {
    developerPermissions: {
      getStatus: async () => {
        if (mode === 'retry' && reads++ === 0) {
          throw new Error('Fixture permissions unavailable')
        }
        return states
      },
      request: async ({ id }) => {
        if (mode === 'requesting') {
          return new Promise(() => {})
        }
        const state = states.find((entry) => entry.id === id)
        if (state) {
          state.status = 'granted'
        }
        return { id, status: 'granted', openedSystemSettings: false }
      },
      openSettings: async () => {},
      testLocalNetworkConnection: async ({ host, port }) => ({
        ok: false,
        host,
        port,
        testedAt: 1,
        failure: 'timeout'
      })
    }
  }
  if (mode === 'modules') {
    api.repos = { pickFolder: async () => null }
    api.localModules = {
      command: async () => ({
        status: {
          enabled: true,
          available: true,
          instance: 'storybook',
          revision: 0,
          bindings: [],
          windows: []
        }
      })
    }
  }
  const management: Pick<Window['api']['pty']['management'], 'macTccAttribution'> = {
    macTccAttribution: async () => ({
      health: mode === 'attribution' ? 'severed' : 'intact',
      folderAccessMismatch: null
    })
  }
  return {
    api,
    prepare: () =>
      replaceProperty(api, 'pty', {
        management: { ...window.api?.pty?.management, ...management }
      })
  }
}

export function mobileSession(
  mode:
    | 'empty'
    | 'paired'
    | 'waiting'
    | 'retry'
    | 'copy-only'
    | 'access'
    | 'loading-devices'
    | 'retry-devices'
): SetupSession {
  const devices =
    mode === 'paired' || mode === 'retry-devices'
      ? [
          {
            deviceId: 'story-phone',
            name: 'Studio phone',
            pairedAt: 1,
            lastSeenAt: 1,
            usesLegacyEncryption: true
          }
        ]
      : []
  let fixtureDevices = devices
  let attempts = 0
  let deviceRequests = 0
  let grants: RuntimeAccessGrant[] =
    mode === 'access'
      ? [
          {
            deviceId: 'story-grant',
            name: 'Studio browser',
            createdAt: 1,
            lastSeenAt: null,
            olderPairingMethod: true
          }
        ]
      : []
  const endpoint = 'ws://192.0.2.25:6768'
  const pairingUrl = storyPairingLink(endpoint, 'mobile')
  return {
    api: {
      shell: { openUrl: async () => {} },
      ui: { writeClipboardText: async () => {} },
      mobile: {
        listNetworkInterfaces: async () => ({
          interfaces: [{ name: 'Wi-Fi', address: '192.0.2.25', hasDefaultRoute: true }]
        }),
        listDevices: async () => {
          if (mode === 'loading-devices') {
            return new Promise(() => {})
          }
          if (mode === 'retry-devices' && deviceRequests++ === 0) {
            throw new Error('Fixture device list unavailable')
          }
          return { devices: fixtureDevices }
        },
        revokeDevice: async ({ deviceId }) => {
          fixtureDevices = fixtureDevices.filter((device) => device.deviceId !== deviceId)
          return { revoked: true }
        },
        getPairingQR: async () => {
          if (mode === 'waiting') {
            return new Promise(() => {})
          }
          if (mode === 'retry' && attempts++ === 0) {
            return { available: false, guidance: 'Pairing is unavailable on this interface.' }
          }
          const qrDataUrl =
            mode === 'copy-only' ? null : await QRCodeBrowser.toDataURL(pairingUrl, { width: 232 })
          return {
            available: true,
            qrDataUrl,
            qrSize: qrDataUrl ? 232 : null,
            pairingUrl,
            endpoint,
            deviceId: 'story-new-phone',
            expiresAt: null
          }
        },
        listRuntimeAccessGrants: async () => ({ grants }),
        revokeRuntimeAccess: async ({ deviceId }) => {
          grants = grants.filter((grant) => grant.deviceId !== deviceId)
          return { revoked: true }
        },
        getRuntimePairingUrl: async () => {
          const deviceId = 'story-generated-grant'
          grants = [
            ...grants.filter((grant) => grant.deviceId !== deviceId),
            {
              deviceId,
              name: 'Studio access link',
              createdAt: 1,
              lastSeenAt: null
            }
          ]
          return {
            available: true,
            pairingUrl: storyPairingLink(endpoint, 'runtime'),
            endpoint,
            webClientUrl: null,
            deviceId,
            expiresAt: null
          }
        }
      }
    },
    store: { closeMobilePage: () => {} },
    prepare: () => {
      const previousDevices = getPairedMobileDevicesSnapshot()
      const previousLinkCache = { ...runtimePairingLinkCache }
      replacePairedMobileDevices(mode === 'retry-devices' ? [] : devices)
      runtimePairingLinkCache.intent = 'another'
      runtimePairingLinkCache.selectedAddress = ''
      runtimePairingLinkCache.customAddress = ''
      runtimePairingLinkCache.runtimePairingUrl = null
      runtimePairingLinkCache.webClientUrl = null
      runtimePairingLinkCache.runtimePairingDeviceId = null
      runtimePairingLinkCache.generatedAddress = null
      runtimePairingLinkCache.expiresAt = null
      return () => {
        replacePairedMobileDevices(previousDevices)
        Object.assign(runtimePairingLinkCache, previousLinkCache)
      }
    }
  }
}

export function useHostSettings() {
  const settings = useAppStore((state) => state.settings)
  const [fallback] = useState(() => setupSettings())
  return settings ?? fallback
}
