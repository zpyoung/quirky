import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  hostReportsAllOwnedSettings,
  projectHostOwnedSettings,
  type HostOwnedSettings
} from '../../../../shared/host-owned-settings'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

const HOST_SETTINGS_TIMEOUT_MS = 15_000
const HOST_SETTINGS_REFRESH_MS = 15_000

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

type RequestScope = {
  environmentId: string
  lifetime: AbortController
  revision: number
  writesInFlight: number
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
  const [remote, setRemote] = useState<{
    environmentId: string
    settings: RemoteSettingsProjectionState<Value>
  } | null>(null)
  const scope = useRef<RequestScope | null>(null)

  useEffect(() => {
    if (!environmentId) {
      return
    }
    const lifetime = new AbortController()
    const current: RequestScope = { environmentId, lifetime, revision: 0, writesInFlight: 0 }
    scope.current = current
    let reading = false
    let loaded = false
    const load = async (): Promise<void> => {
      if (reading || current.writesInFlight > 0) {
        return
      }
      reading = true
      const readRevision = current.revision
      try {
        const result = await callRuntimeRpc<HostSettingsReply>(
          { kind: 'environment', environmentId },
          'settings.get',
          undefined,
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS, signal: lifetime.signal }
        )
        if (!lifetime.signal.aborted && readRevision === current.revision) {
          loaded = true
          setRemote({ environmentId, settings: project(result.settings) })
        }
      } catch (error) {
        if (!lifetime.signal.aborted && !loaded && readRevision === current.revision) {
          console.error('Failed to load host settings:', error)
          setRemote((previous) =>
            previous?.environmentId === environmentId && previous.settings.state === 'ready'
              ? previous
              : { environmentId, settings: { state: 'error' } }
          )
        }
      } finally {
        reading = false
      }
    }
    const refreshVisible = (): void => {
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        void load()
      }
    }
    void load()
    const timer = window.setInterval(refreshVisible, HOST_SETTINGS_REFRESH_MS)
    window.addEventListener('focus', refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      lifetime.abort()
      if (scope.current === current) {
        scope.current = null
      }
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [environmentId, project])

  const updateRemote = useCallback(
    async (updates: Update): Promise<void> => {
      const current = scope.current
      if (!environmentId || current?.environmentId !== environmentId) {
        return
      }
      const writeRevision = ++current.revision
      current.writesInFlight++
      try {
        const result = await callRuntimeRpc<HostSettingsReply>(
          { kind: 'environment', environmentId },
          'settings.update',
          updates,
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
        )
        if (!current.lifetime.signal.aborted && current.revision === writeRevision) {
          setRemote({ environmentId, settings: project(result.settings) })
        }
      } catch (error) {
        if (current.lifetime.signal.aborted) {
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
      }
    },
    [environmentId, hostName, project]
  )
  return {
    settings: remote?.environmentId === environmentId ? remote.settings : { state: 'loading' },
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

  if (!environmentId) {
    return {
      settings: { state: 'ready', values: projectHostOwnedSettings(localSettings) },
      update: async (updates) => {
        await updateLocalSettings(updates)
      }
    }
  }
  return remote
}
