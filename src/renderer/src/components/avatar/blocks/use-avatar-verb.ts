import { useCallback, useContext, useState } from 'react'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { ChatTurnEnvContext } from '../../native-chat/chat-turn-env-context'
import { useAvatarChat } from './avatar-chat-context'

/** The `avatar.*` methods a block may run for you. */
export type AvatarUserVerb = 'avatar.answer' | 'avatar.reopen' | 'avatar.ruleConfirm'

// SAFETY: outside a chat the Avatar owner is the local runtime.
const LOCAL_TARGET = { kind: 'local' } as const

/**
 * Runs one of your avatar verbs on the avatar's host, one at a time, keeping its failure as text
 * to show where you acted. A success reads the avatar's data again. `run` resolves true on success.
 * Outside a chat, such as the down pane's direct items, it runs on the local host.
 */
export function useAvatarVerb(): {
  pending: boolean
  error: string | null
  run: (method: AvatarUserVerb, params: Record<string, unknown>) => Promise<boolean>
} {
  const target = useContext(ChatTurnEnvContext)?.target ?? LOCAL_TARGET
  const feed = useAvatarChat()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refresh = feed?.refresh
  const readOnly = feed?.readOnly === true
  const run = useCallback(
    async (method: AvatarUserVerb, params: Record<string, unknown>): Promise<boolean> => {
      if (readOnly) {
        return false
      }
      setPending(true)
      setError(null)
      try {
        await callRuntimeRpc(target, method, params)
        refresh?.()
        return true
      } catch (caught) {
        setError(
          readIpcErrorDetail(caught) ?? (caught instanceof Error ? caught.message : String(caught))
        )
        return false
      } finally {
        setPending(false)
      }
    },
    [readOnly, refresh, target]
  )
  return { pending: pending || readOnly, error, run }
}
