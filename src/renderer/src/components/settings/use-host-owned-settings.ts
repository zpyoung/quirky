import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { onRuntimeHostSettingsInvalidated } from '@/runtime/runtime-client-events'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../shared/runtime-host-status'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  hostReportsAllOwnedSettings,
  projectHostOwnedSettings,
  type HostOwnedSettings
} from '../../../../shared/host-owned-settings'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

const HOST_SETTINGS_TIMEOUT_MS = 15_000
const LOADING = { state: 'loading' } as const
const ERROR = { state: 'error' } as const

/** `unsupported`: an older host that neither reports nor accepts these settings. */
export type RemoteSettingsProjectionState<Value> =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'error' }
  | { state: 'ready'; values: Value }

export type HostOwnedSettingsState = RemoteSettingsProjectionState<HostOwnedSettings>

export type HostOwnedSettingsModel = {
  settings: HostOwnedSettingsState
  update: (updates: Partial<HostOwnedSettings>) => Promise<void>
}

type HostSettingsReply = { settings: Record<string, unknown> }

type HostIdentity = {
  environmentId: string
  pairingRevision: number
  connectionGeneration: number
  runtimeId: string | undefined
}

type RequestScope = {
  identity: HostIdentity
  lifetime: AbortController
  revision: number
  writesInFlight: number
  refresh: () => void
}

function settingsPairingRevision(state: AppState, environmentId: string): number | undefined {
  const environment = state.runtimeEnvironments.find(({ id }) => id === environmentId)
  return environment?.pairingRevision ?? environment?.createdAt
}

function settingsRuntimeId(state: AppState, environmentId: string): string | undefined {
  return lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(environmentId))?.runtimeId
}

function isCurrentSettingsHost(identity: HostIdentity): boolean {
  const { environmentId, pairingRevision, connectionGeneration, runtimeId } = identity
  const state = useAppStore.getState()
  return (
    settingsPairingRevision(state, environmentId) === pairingRevision &&
    getRuntimeEnvironmentConnectionGeneration(environmentId) === connectionGeneration &&
    settingsRuntimeId(state, environmentId) === runtimeId &&
    !isRuntimeHostContactRevoked(state.runtimeStatusByEnvironmentId.get(environmentId))
  )
}

function readReply(reply: HostSettingsReply['settings']): HostOwnedSettingsState {
  return hostReportsAllOwnedSettings(reply)
    ? { state: 'ready', values: projectHostOwnedSettings(reply) }
    : { state: 'unsupported' }
}

export function useRemoteSettingsProjection<Value, Update extends Record<string, unknown>>(args: {
  environmentId: string | null
  hostName: string | null
  project: (settings: HostSettingsReply['settings']) => RemoteSettingsProjectionState<Value>
}): {
  settings: RemoteSettingsProjectionState<Value>
  update: (updates: Update) => Promise<void>
} {
  const { environmentId, hostName, project } = args
  const pairingRevision = useAppStore((state) =>
    environmentId ? settingsPairingRevision(state, environmentId) : undefined
  )
  const connectionGeneration = useAppStore(() =>
    environmentId ? getRuntimeEnvironmentConnectionGeneration(environmentId) : 0
  )
  const runtimeId = useAppStore((state) =>
    environmentId ? settingsRuntimeId(state, environmentId) : undefined
  )
  const unavailable = useAppStore(
    (state) =>
      environmentId !== null &&
      ((pairingRevision === undefined && state.runtimeEnvironmentCatalogHydrated) ||
        isRuntimeHostContactRevoked(state.runtimeStatusByEnvironmentId.get(environmentId)))
  )
  const identity = useMemo(
    (): HostIdentity | null =>
      environmentId && pairingRevision !== undefined && !unavailable
        ? { environmentId, pairingRevision, connectionGeneration, runtimeId }
        : null,
    [environmentId, pairingRevision, connectionGeneration, runtimeId, unavailable]
  )
  const [remote, setRemote] = useState<{
    identity: HostIdentity
    settings: RemoteSettingsProjectionState<Value>
  } | null>(null)
  const scope = useRef<RequestScope | null>(null)

  useLayoutEffect(() => {
    if (!identity) {
      return
    }
    const { environmentId, pairingRevision, runtimeId } = identity
    const lifetime = new AbortController()
    let reading = false
    let pending = false
    const isCurrent = (): boolean => scope.current === current && isCurrentSettingsHost(identity)
    const load = async (): Promise<void> => {
      if (reading || current.writesInFlight > 0 || !pending || !isCurrent()) {
        return
      }
      pending = false
      reading = true
      const readRevision = current.revision
      try {
        const result = await callRuntimeRpc<HostSettingsReply>(
          { kind: 'environment', environmentId },
          'settings.get',
          undefined,
          {
            timeoutMs: HOST_SETTINGS_TIMEOUT_MS,
            signal: lifetime.signal,
            expectedEnvironmentPairingRevision: pairingRevision,
            expectedEnvironmentRuntimeId: runtimeId,
            beforeSend: () => {
              if (!isCurrent()) {
                throw new Error('Settings host changed')
              }
            }
          }
        )
        if (isCurrent() && !pending && readRevision === current.revision) {
          setRemote({ identity, settings: project(result.settings) })
        }
      } catch {
        if (isCurrent() && !pending && readRevision === current.revision) {
          setRemote((previous) =>
            previous?.identity === identity && previous.settings.state === 'ready'
              ? previous
              : { identity, settings: ERROR }
          )
        }
      } finally {
        reading = false
        if (pending) {
          void load()
        }
      }
    }
    const invalidate = (): void => {
      pending = true
      void load()
    }
    const current: RequestScope = {
      identity,
      lifetime,
      revision: 0,
      writesInFlight: 0,
      refresh: () => void load()
    }
    scope.current = current
    const refreshVisible = (): void => {
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        invalidate()
      }
    }
    const unsubscribe = onRuntimeHostSettingsInvalidated(environmentId, invalidate)
    window.addEventListener('focus', refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    invalidate()
    return () => {
      scope.current = null
      lifetime.abort()
      unsubscribe()
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [identity, project])

  const updateRemote = useCallback(
    async (updates: Update): Promise<void> => {
      const current = scope.current
      if (!identity || current?.identity !== identity || !isCurrentSettingsHost(identity)) {
        return
      }
      const { environmentId, pairingRevision, runtimeId } = identity
      const isCurrent = (): boolean => scope.current === current && isCurrentSettingsHost(identity)
      const writeRevision = ++current.revision
      current.writesInFlight++
      try {
        const result = await callRuntimeRpc<HostSettingsReply>(
          { kind: 'environment', environmentId },
          'settings.update',
          updates,
          {
            timeoutMs: HOST_SETTINGS_TIMEOUT_MS,
            expectedEnvironmentPairingRevision: pairingRevision,
            expectedEnvironmentRuntimeId: runtimeId,
            beforeSend: () => {
              if (!isCurrent()) {
                throw new Error('Settings host changed')
              }
            }
          }
        )
        if (isCurrent() && current.revision === writeRevision) {
          setRemote({ identity, settings: project(result.settings) })
        }
      } catch (error) {
        if (!isCurrent()) {
          return
        }
        toast.error(
          translate(
            'components.settings.hostOwned.updateFailed',
            'Could not update the setting on {{host}}.',
            { host: hostName ?? '' }
          ),
          { description: error instanceof Error ? error.message : String(error) }
        )
      } finally {
        current.writesInFlight--
        current.refresh()
      }
    },
    [identity, hostName, project]
  )
  return {
    settings: unavailable ? ERROR : remote?.identity === identity ? remote.settings : LOADING,
    update: updateRemote
  }
}

/** This Mac's settings use local persistence; the selected paired host uses runtime RPC. */
export function useHostOwnedSettings(args: {
  target: RuntimeClientTarget
  localSettings: GlobalSettings
  updateLocalSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  hostName: string | null
}): HostOwnedSettingsModel {
  const { target, localSettings, updateLocalSettings, hostName } = args
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const remote = useRemoteSettingsProjection<HostOwnedSettings, Partial<HostOwnedSettings>>({
    environmentId,
    hostName,
    project: readReply
  })

  if (target.kind === 'local') {
    return {
      settings: { state: 'ready', values: projectHostOwnedSettings(localSettings) },
      update: async (updates) => {
        await updateLocalSettings(updates)
      }
    }
  }
  return remote
}
