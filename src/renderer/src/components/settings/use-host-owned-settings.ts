import { useCallback, useEffect, useState } from 'react'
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

  useEffect(() => {
    if (!environmentId) {
      return
    }
    let current = true
    void callRuntimeRpc<HostSettingsReply>(
      { kind: 'environment', environmentId },
      'settings.get',
      undefined,
      { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
    ).then(
      (result) => {
        if (current) {
          setRemote({ environmentId, settings: readReply(result.settings) })
        }
      },
      (error: unknown) => {
        console.error('Failed to load host settings:', error)
        if (current) {
          setRemote({ environmentId, settings: { state: 'error' } })
        }
      }
    )
    return () => {
      current = false
    }
  }, [environmentId])

  const updateRemote = useCallback(
    async (updates: Partial<HostOwnedSettings>): Promise<void> => {
      if (!environmentId) {
        return
      }
      try {
        const result = await callRuntimeRpc<HostSettingsReply>(
          { kind: 'environment', environmentId },
          'settings.update',
          updates,
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
        )
        // a write that resolves after another host loaded must not replace that host's values
        setRemote((current) =>
          current && current.environmentId !== environmentId
            ? current
            : { environmentId, settings: readReply(result.settings) }
        )
      } catch (error) {
        toast.error(
          translate(
            'components.settings.hostOwned.updateFailed',
            'Could not update the setting on {{host}}.',
            { host: hostName ?? '' }
          ),
          { description: error instanceof Error ? error.message : String(error) }
        )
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
