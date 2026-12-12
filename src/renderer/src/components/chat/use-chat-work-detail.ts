import { useEffect, useRef, useState } from 'react'
import {
  resolveNativeChatWorkDetail,
  type NativeChatWorkDetail
} from '../../../../shared/native-chat-appearance-settings'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import { subscribeRuntimeHostContactRegained } from '@/runtime/runtime-host-contact-regained'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'

const READ_TIMEOUT_MS = 5_000

const confirmedListeners = new Map<string, Set<(value: NativeChatWorkDetail) => void>>()

function hostPairingKey(environmentId: string, pairingRevision: number | undefined): string {
  return `${environmentId}:${pairingRevision ?? ''}`
}

/**
 * Hands every mounted chat of one host pairing the Work detail that host confirmed it saved, so an
 * open chat follows the change without a remount; chats of another host or pairing ignore it.
 */
export function publishChatWorkDetail(
  environmentId: string,
  pairingRevision: number | undefined,
  value: NativeChatWorkDetail
): void {
  const listeners = confirmedListeners.get(hostPairingKey(environmentId, pairingRevision))
  for (const listener of listeners ?? []) {
    listener(value)
  }
}

function subscribeChatWorkDetail(
  key: string,
  listener: (value: NativeChatWorkDetail) => void
): () => void {
  const listeners = confirmedListeners.get(key) ?? new Set()
  confirmedListeners.set(key, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && confirmedListeners.get(key) === listeners) {
      confirmedListeners.delete(key)
    }
  }
}

/**
 * How settled runs open by default in a chat: this app's own setting for its own chats, and the
 * serving host's for a server's chats, read when the chat opens, the pairing changes or contact
 * with the host returns, and taken as soon as this app saves a change there
 * (`publishChatWorkDetail`). A host that predates the setting leaves this app's choice in place; a
 * read that fails keeps the host's last value, or this app's choice when none was read.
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
  const readKey = environmentId === null ? null : hostPairingKey(environmentId, pairingRevision)
  const [contact, setContact] = useState(0)
  const pendingRead = useRef<AbortController | null>(null)
  useEffect(() => {
    if (environmentId === null) {
      return undefined
    }
    return subscribeRuntimeHostContactRegained(environmentId, () =>
      setContact((count) => count + 1)
    )
  }, [environmentId])
  useEffect(() => {
    if (readKey === null) {
      return undefined
    }
    return subscribeChatWorkDetail(readKey, (value) => {
      // a read sent before the save could still answer with the value it replaced
      pendingRead.current?.abort()
      setRemote({ key: readKey, value })
    })
  }, [readKey])
  useEffect(() => {
    if (environmentId === null || readKey === null) {
      return
    }
    const controller = new AbortController()
    pendingRead.current = controller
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
          setRemote((current) =>
            current?.key === readKey ? current : { key: readKey, value: null }
          )
        }
      })
    return () => controller.abort()
  }, [contact, environmentId, pairingRevision, readKey])
  return (remote?.key === readKey ? remote.value : null) ?? local
}
