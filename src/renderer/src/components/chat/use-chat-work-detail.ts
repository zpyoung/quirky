import { useEffect, useState } from 'react'
import {
  resolveNativeChatWorkDetail,
  type NativeChatWorkDetail
} from '../../../../shared/native-chat-appearance-settings'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'

const READ_TIMEOUT_MS = 5_000

/**
 * How settled runs open by default in a chat: this app's own setting for its own chats, and the
 * serving host's for a server's chats, read when the chat opens or the pairing changes. A host
 * that predates the setting, or one that cannot be read, leaves this app's choice in place.
 */
export function useChatWorkDetail(target: RuntimeClientTarget): NativeChatWorkDetail {
  const local = useAppStore((state) =>
    resolveNativeChatWorkDetail(state.settings?.nativeChatAppearance)
  )
  const environmentId = runtimeTargetEnvironmentId(target)
  const pairingRevision = useAppStore((state) => {
    if (environmentId === null) {
      return undefined
    }
    const environment = state.runtimeEnvironments.find(({ id }) => id === environmentId)
    return environment?.pairingRevision ?? environment?.createdAt
  })
  const [remote, setRemote] = useState<{
    key: string
    value: NativeChatWorkDetail | null
  } | null>(null)
  const readKey = `${environmentId ?? ''}:${pairingRevision ?? ''}`
  useEffect(() => {
    if (environmentId === null) {
      return
    }
    const controller = new AbortController()
    void callRuntimeRpc<{ settings?: { nativeChatWorkDetail?: unknown } }>(
      { kind: 'environment', environmentId },
      'settings.get',
      undefined,
      {
        timeoutMs: READ_TIMEOUT_MS,
        signal: controller.signal,
        suppressFeatureInteraction: true,
        ...(pairingRevision === undefined
          ? {}
          : { expectedEnvironmentPairingRevision: pairingRevision })
      }
    )
      .then((reply) => {
        const value = reply?.settings?.nativeChatWorkDetail
        if (!controller.signal.aborted) {
          setRemote({
            key: readKey,
            value: value === 'compact' || value === 'detailed' ? value : null
          })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRemote({ key: readKey, value: null })
        }
      })
    return () => controller.abort()
  }, [environmentId, pairingRevision, readKey])
  return (remote?.key === readKey ? remote.value : null) ?? local
}
