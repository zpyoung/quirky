import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { errorMessage } from '../../../../shared/error-message'
import {
  DEFAULT_NATIVE_CHAT_WORK_DETAIL,
  type NativeChatWorkDetail
} from '../../../../shared/native-chat-appearance-settings'
import { useAppStore } from '../../store'
import { publishChatWorkDetail } from '../chat/use-chat-work-detail'
import { Button } from '../ui/button'
import { SettingsRow, SettingsSegmentedControl } from './SettingsFormControls'
import { getChatWorkDetailOptions } from './chat-appearance-search'
import type { SettingsHostScope } from './settings-host-scope'

const SETTINGS_TIMEOUT_MS = 15_000

type WorkDetailReply = { settings: { nativeChatWorkDetail?: unknown } }
type RemoteWorkDetail =
  | { kind: 'loading' | 'unsupported' | 'failed' }
  | { kind: 'ready' | 'saving'; value: NativeChatWorkDetail }

/** An older host omits the key; it keeps no Work detail and must never be sent one. */
export function readRemoteWorkDetail({ settings }: WorkDetailReply): RemoteWorkDetail {
  const value = settings.nativeChatWorkDetail
  return value === 'compact' || value === 'detailed'
    ? { kind: 'ready', value }
    : { kind: 'unsupported' }
}

/** The Work detail control: this app's own chats save locally, a chosen server's chats on that
 *  server, so every client of that server opens its runs the same way. */
export function ChatWorkDetailSetting({
  hostScope,
  label,
  description,
  localValue,
  onLocalChange
}: {
  hostScope: SettingsHostScope
  label: string
  description?: string
  localValue: NativeChatWorkDetail
  onLocalChange: (value: NativeChatWorkDetail) => void
}): React.JSX.Element {
  const environmentId = runtimeTargetEnvironmentId(hostScope.target)
  const environment = useAppStore((state) =>
    environmentId === null
      ? undefined
      : state.runtimeEnvironments.find(({ id }) => id === environmentId)
  )
  if (environmentId !== null) {
    const pairingRevision = environment?.pairingRevision ?? environment?.createdAt
    return (
      <RemoteChatWorkDetailSetting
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
  return (
    <SettingsRow
      label={label}
      description={description}
      control={
        <SettingsSegmentedControl
          value={localValue}
          onChange={onLocalChange}
          options={getChatWorkDetailOptions()}
          ariaLabel={label}
        />
      }
    />
  )
}

function RemoteChatWorkDetailSetting({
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
  const [remote, setRemote] = useState<RemoteWorkDetail>({ kind: 'loading' })
  const currentRead = useRef<AbortController | null>(null)
  const load = useCallback(async () => {
    currentRead.current?.abort()
    const controller = new AbortController()
    currentRead.current = controller
    setRemote({ kind: 'loading' })
    try {
      const result = await callRuntimeRpc<WorkDetailReply>(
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
        setRemote(readRemoteWorkDetail(result))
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

  async function save(value: NativeChatWorkDetail): Promise<void> {
    const signal = currentRead.current?.signal
    if (remote.kind !== 'ready' || remote.value === value || !signal || signal.aborted) {
      return
    }
    setRemote({ kind: 'saving', value })
    try {
      const result = await callRuntimeRpc<WorkDetailReply>(
        { kind: 'environment', environmentId },
        'settings.update',
        { nativeChatWorkDetail: value },
        { timeoutMs: SETTINGS_TIMEOUT_MS, expectedEnvironmentPairingRevision: pairingRevision }
      )
      const saved = readRemoteWorkDetail(result)
      if (saved.kind === 'ready') {
        publishChatWorkDetail(environmentId, pairingRevision, saved.value)
      }
      if (!signal.aborted) {
        setRemote(saved)
      }
    } catch (error) {
      if (!signal.aborted) {
        toast.error(
          translate(
            'settings.appearance.chat.workDetailHostSaveFailed',
            'Could not update Work detail on {{host}}.',
            { host }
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
          'settings.appearance.chat.workDetailUpdateHost',
          'Update Quirky on {{host}} to change this setting there.',
          { host }
        )
      : remote.kind === 'failed'
        ? translate(
            'settings.appearance.chat.workDetailHostReadFailed',
            'Could not load Work detail on {{host}}.',
            { host }
          )
        : description

  return (
    <SettingsRow
      label={label}
      description={note}
      control={
        <div className="flex items-center gap-2">
          {available && remote.kind === 'failed' ? (
            <Button type="button" variant="ghost" size="xs" onClick={() => void load()}>
              {translate('common.retry', 'Retry')}
            </Button>
          ) : null}
          <SettingsSegmentedControl
            value={'value' in remote ? remote.value : DEFAULT_NATIVE_CHAT_WORK_DETAIL}
            onChange={(value) => void save(value)}
            options={getChatWorkDetailOptions().map((option) => ({
              ...option,
              disabled: !available || remote.kind !== 'ready'
            }))}
            ariaLabel={label}
          />
        </div>
      }
    />
  )
}
