import { useCallback, useState } from 'react'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useChatTurnEnv } from '../../chat/turn/chat-turn-env'
import { useAvatarChat } from './avatar-chat-context'

/** The `avatar.*` methods a block may run for you. */
export type AvatarUserVerb = 'avatar.answer' | 'avatar.reopen' | 'avatar.ruleConfirm'

/**
 * Runs one of your avatar verbs on the avatar's host, one at a time, keeping its failure as text
 * to show where you acted. A success reads the avatar's data again. `run` resolves true on success.
 */
export function useAvatarVerb(): {
  pending: boolean
  error: string | null
  run: (method: AvatarUserVerb, params: Record<string, unknown>) => Promise<boolean>
} {
  const { target } = useChatTurnEnv()
  const feed = useAvatarChat()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refresh = feed?.refresh
  const run = useCallback(
    async (method: AvatarUserVerb, params: Record<string, unknown>): Promise<boolean> => {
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
    [refresh, target]
  )
  return { pending, error, run }
}
