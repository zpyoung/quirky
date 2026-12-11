import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { selectChatPaneHeadAsks } from '@/store/slices/fork-ask-question-tool/asks'
import { AskPromptCard } from './AskPromptCard'

/**
 * Pane-less asks and legacy structured-pane asks still use the app-level stack.
 */
export function GlobalAskPrompt(): React.JSX.Element | null {
  const globalAsks = useAppStore((state) => state.globalAsks)
  const chatPaneAsks = useAppStore(useShallow(selectChatPaneHeadAsks))
  if (globalAsks.length === 0 && chatPaneAsks.length === 0) {
    return null
  }
  return (
    <>
      {[...globalAsks, ...chatPaneAsks].map((entry) =>
        entry.spec ? (
          <AskPromptCard
            key={entry.askId}
            model={{ ...entry, spec: entry.spec }}
            target={{ kind: 'local' }}
          />
        ) : null
      )}
    </>
  )
}
