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
export type HostOwnedSettingsState =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'error' }
  | { state: 'ready'; values: HostOwnedSettings }

export type HostOwnedSettingsModel = {
  settings: HostOwnedSettingsState
  update: (updates: Partial<HostOwnedSettings>) => Promise<void>
}

type HostSettingsReply = { settings: Partial<GlobalSettings> }

function readReply(reply: Partial<GlobalSettings>): HostOwnedSettingsState {
  return hostReportsAllOwnedSettings(reply)
    ? { state: 'ready', values: projectHostOwnedSettings(reply) }
    : { state: 'unsupported' }
}

/**
 * Reads and writes host-owned settings on the host Settings is scoped to: this app's own settings
 * for this computer, or a paired server's through settings.get and settings.update.
 */
export function useHostOwnedSettings(args: {
  target: RuntimeClientTarget
  localSettings: GlobalSettings
  updateLocalSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  hostName: string | null
}): HostOwnedSettingsModel {
  const { target, localSettings, updateLocalSettings, hostName } = args
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [remote, setRemote] = useState<{
    environmentId: string
    settings: HostOwnedSettingsState
  } | null>(null)
  const revision = useRef(0)
  const writesInFlight = useRef(0)

  useEffect(() => {
    if (!environmentId) {
      return
    }
    const lifetime = new AbortController()
    let reading = false
    let loaded = false
    const load = async (): Promise<void> => {
      if (reading || writesInFlight.current > 0) {
        return
      }
      reading = true
      const readRevision = revision.current
      try {
        const result = await callRuntimeRpc<HostSettingsReply>(
          { kind: 'environment', environmentId },
          'settings.get',
          undefined,
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS, signal: lifetime.signal }
        )
        if (!lifetime.signal.aborted && readRevision === revision.current) {
          loaded = true
          setRemote({ environmentId, settings: readReply(result.settings) })
        }
      } catch (error) {
        if (!lifetime.signal.aborted && !loaded && readRevision === revision.current) {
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
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [environmentId])

  const updateRemote = useCallback(
    async (updates: Partial<HostOwnedSettings>): Promise<void> => {
      if (!environmentId) {
        return
      }
      const writeRevision = ++revision.current
      writesInFlight.current++
      try {
        const result = await callRuntimeRpc<HostSettingsReply>(
          { kind: 'environment', environmentId },
          'settings.update',
          updates,
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
        )
        // a write that resolves after another host loaded must not replace that host's values
        if (writeRevision === revision.current) {
          setRemote((current) =>
            current && current.environmentId !== environmentId
              ? current
              : { environmentId, settings: readReply(result.settings) }
          )
        }
      } catch (error) {
        toast.error(
          translate(
            'components.settings.hostOwned.updateFailed',
            'Could not update the setting on {{host}}.',
            { host: hostName ?? '' }
          ),
          { description: error instanceof Error ? error.message : String(error) }
        )
      } finally {
        writesInFlight.current--
      }
    },
    [environmentId, hostName]
  )

  if (!environmentId) {
    return {
      settings: { state: 'ready', values: projectHostOwnedSettings(localSettings) },
      update: async (updates) => {
        await updateLocalSettings(updates)
      }
    }
  }
  return {
    settings: remote?.environmentId === environmentId ? remote.settings : { state: 'loading' },
    update: updateRemote
  }
}
