import { useCallback, useState } from 'react'
import type {
  PluginAgentChatTarget,
  RunningPluginAgentChat
} from '../../../../shared/plugins/plugin-agent-running-chat'
import { PluginStopChatsDialog } from './PluginStopChatsDialog'

type Question = {
  chats: RunningPluginAgentChat[]
  confirmLabel: string
  answer: (stop: boolean) => void
}

/**
 * Asks before a change that would cut off running turns. `stopThenRun` calls `change` at once when
 * nothing runs, and resolves false when the person keeps the turns. Render `stopDialog` beside the
 * control that makes the change.
 */
export function usePluginStopChatsConfirm() {
  const [question, setQuestion] = useState<Question | null>(null)

  const stopThenRun = useCallback(
    async (
      target: PluginAgentChatTarget,
      confirmLabel: string,
      change: (stop: { stopRunning?: true }) => Promise<unknown>
    ): Promise<boolean> => {
      const attempt = async (mayAskAgain: boolean): Promise<boolean> => {
        const chats = await window.api.plugins.runningAgentChats(target)
        const running = chats.length > 0
        if (running) {
          const stop = await new Promise<boolean>((answer) =>
            setQuestion({ chats, confirmLabel, answer })
          )
          setQuestion(null)
          if (!stop) {
            return false
          }
        }
        try {
          await change(running ? { stopRunning: true } : {})
        } catch (error) {
          // A turn that started after the host was asked is asked about too.
          if (mayAskAgain && !running && String(error).includes('plugin_agent_busy')) {
            return attempt(false)
          }
          throw error
        }
        return true
      }
      return attempt(true)
    },
    []
  )

  const stopDialog = question ? (
    <PluginStopChatsDialog
      chats={question.chats}
      confirmLabel={question.confirmLabel}
      onAnswer={question.answer}
    />
  ) : null

  return { stopThenRun, stopDialog }
}
