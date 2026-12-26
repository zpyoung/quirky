import type { ComponentProps } from 'react'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { ChatFreshStartAction } from '../fresh-start/ChatFreshStartAction'
import { ChatCandidateCheckpointsAction } from '../candidate-checkpoints/ChatCandidateCheckpointsAction'
import { ChatContextAction } from '../context/ChatContextAction'
import { ChatHandleField } from './ChatHandleField'
import { ChatHeader } from './ChatHeader'
import { ChatUndoRewindAction } from './ChatUndoRewindAction'
import { useChatHeaderFork } from './use-chat-header-fork'

type Drawn = Omit<
  ComponentProps<typeof ChatHeader>,
  | 'handle'
  | 'cacheTtlMs'
  | 'context'
  | 'undoRewind'
  | 'freshStart'
  | 'candidates'
  | 'fork'
  | 'trailing'
>

/** How long the person's prompt cache lasts, or 0 while its timer is off. */
export function useChatCacheTtlMs(): number {
  return useAppStore((state) =>
    state.settings?.promptCacheTimerEnabled ? state.settings.promptCacheTtlMs : 0
  )
}

/** The built-in chat's header: the drawn row with its ping handle, rewind undo and Fork. */
export function ChatSessionHeader({
  target,
  sessionId,
  journalEpoch,
  forkAvailable,
  canStartFresh,
  onForked,
  ...drawn
}: Drawn & {
  target: RuntimeClientTarget
  sessionId: string
  journalEpoch?: string | null
  /** The host advertises `agentSession.fork`. */
  forkAvailable: boolean
  canStartFresh: boolean
  onForked: ((sessionId: string, agent?: string) => void) | undefined
}): React.JSX.Element {
  const fork = useChatHeaderFork({ target, sessionId, available: forkAvailable, onForked })
  const cacheTtlMs = useChatCacheTtlMs()
  const turnBusy = drawn.status.kind === 'working' || drawn.status.kind === 'waiting'
  return (
    <ChatHeader
      {...drawn}
      handle={<ChatHandleField target={target} sessionId={sessionId} />}
      cacheTtlMs={cacheTtlMs}
      context={
        <ChatContextAction
          target={target}
          sessionId={sessionId}
          agent={drawn.sessionAgent}
          turn={drawn.status.kind}
        />
      }
      undoRewind={
        journalEpoch ? (
          <ChatUndoRewindAction
            target={target}
            sessionId={sessionId}
            epoch={journalEpoch}
            busy={turnBusy}
          />
        ) : null
      }
      freshStart={
        canStartFresh ? (
          <ChatFreshStartAction
            target={target}
            sessionId={sessionId}
            agent={drawn.sessionAgent}
            onStarted={onForked}
          />
        ) : null
      }
      candidates={<ChatCandidateCheckpointsAction target={target} sessionId={sessionId} />}
      {...(fork ? { fork } : {})}
    />
  )
}
