import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { errorMessage } from '../../../../shared/error-message'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { useAppStore } from '../../store'
import { Button } from '../ui/button'
import { SettingsSwitchRow } from './SettingsFormControls'
import type { SettingsHostScope } from './settings-host-scope'

const SETTINGS_TIMEOUT_MS = 15_000

type NamingSettings = Pick<GlobalSettings, 'nativeChatAutoName'>
type NamingReply = { settings: NamingSettings }
type RemoteNaming =
  | { kind: 'loading' | 'unsupported' | 'failed' }
  | { kind: 'ready' | 'saving'; checked: boolean }

function readNamingReply({ settings }: NamingReply): RemoteNaming {
  const checked = settings.nativeChatAutoName
  return typeof checked === 'boolean' ? { kind: 'ready', checked } : { kind: 'unsupported' }
}

export function ChatAutoNameSwitch({
  hostScope,
  description,
  localEnabled,
  updateSettings
}: {
  hostScope: SettingsHostScope
  description?: string
  localEnabled: boolean
  updateSettings: (patch: NamingSettings) => void | Promise<void>
}): React.JSX.Element {
  const environmentId = runtimeTargetEnvironmentId(hostScope.target)
  const environment = useAppStore((state) =>
    environmentId === null
      ? undefined
      : state.runtimeEnvironments.find(({ id }) => id === environmentId)
  )
  const label = translate('settings.chat.names.enable', 'Name chats automatically')
  if (environmentId !== null) {
    const pairingRevision = environment?.pairingRevision ?? environment?.createdAt
    return (
      <RemoteChatAutoNameSwitch
        key={`${environmentId}:${pairingRevision ?? ''}:${hostScope.available}`}
        environmentId={environmentId}
        pairingRevision={pairingRevision}
        host={environment?.name ?? environmentId}
        available={hostScope.available}
        label={label}
        description={description}
      />
    )
  }

  async function save(): Promise<void> {
    try {
      await updateSettings({ nativeChatAutoName: !localEnabled })
    } catch (error) {
      toast.error(
        translate('settings.chat.names.saveFailed', 'Could not save chat name settings.'),
        {
          description: errorMessage(error)
        }
      )
    }
  }

  return (
    <SettingsSwitchRow
      settingKey="nativeChatAutoName"
      className="py-0"
      label={label}
      description={description}
      checked={localEnabled}
      onChange={() => void save()}
    />
  )
}

function RemoteChatAutoNameSwitch({
  environmentId,
  pairingRevision,
  host,
  available,
  label,
  description
}: {
  environmentId: string
  pairingRevision?: number
  host: string
  available: boolean
  label: string
  description?: string
}): React.JSX.Element {
  const [remote, setRemote] = useState<RemoteNaming>({ kind: 'loading' })
  const currentRead = useRef<AbortController | null>(null)
  const load = useCallback(async () => {
    currentRead.current?.abort()
    const controller = new AbortController()
    currentRead.current = controller
    setRemote({ kind: 'loading' })
    try {
      const result = await callRuntimeRpc<NamingReply>(
        { kind: 'environment', environmentId },
        'settings.get',
        undefined,
        {
          timeoutMs: SETTINGS_TIMEOUT_MS,
          signal: controller.signal,
          expectedEnvironmentPairingRevision: pairingRevision
        }
      )
      if (!controller.signal.aborted) {
        setRemote(readNamingReply(result))
      }
    } catch {
      if (!controller.signal.aborted) {
        setRemote({ kind: 'failed' })
      }
    }
  }, [environmentId, pairingRevision])

  useEffect(() => {
    if (available) {
      void load()
    }
    return () => currentRead.current?.abort()
  }, [available, load])

  async function save(): Promise<void> {
    const signal = currentRead.current?.signal
    if (remote.kind !== 'ready' || !signal || signal.aborted) {
      return
    }
    const checked = !remote.checked
    setRemote({ kind: 'saving', checked })
    try {
      const result = await callRuntimeRpc<NamingReply>(
        { kind: 'environment', environmentId },
        'settings.update',
        { nativeChatAutoName: checked },
        { timeoutMs: SETTINGS_TIMEOUT_MS, expectedEnvironmentPairingRevision: pairingRevision }
      )
      if (!signal.aborted) {
        setRemote(readNamingReply(result))
      }
    } catch (error) {
      if (!signal.aborted) {
        toast.error(
          translate(
            'settings.chat.names.hostSaveFailed',
            'Could not update chat naming on {{host}}.',
            {
              host
            }
          ),
          { description: errorMessage(error) }
        )
        await load()
      }
    }
  }

  const note = !available
    ? translate(
        'settings.chat.names.hostUnavailable',
        'This server is no longer saved. Choose another host in Settings.'
      )
    : remote.kind === 'unsupported'
      ? translate(
          'settings.chat.names.updateHostToChange',
          'Update Quirky on {{host}} to change this setting there.',
          { host }
        )
      : remote.kind === 'failed'
        ? translate(
            'settings.chat.names.hostReadFailed',
            'Could not load chat naming on {{host}}.',
            {
              host
            }
          )
        : description

  return (
    <>
      <SettingsSwitchRow
        className="py-0"
        label={label}
        description={note}
        checked={'checked' in remote && remote.checked}
        disabled={!available || remote.kind !== 'ready'}
        onChange={() => void save()}
      />
      {available && remote.kind === 'failed' ? (
        <Button type="button" variant="ghost" size="xs" onClick={() => void load()}>
          {translate('common.retry', 'Retry')}
        </Button>
      ) : null}
    </>
  )
}
