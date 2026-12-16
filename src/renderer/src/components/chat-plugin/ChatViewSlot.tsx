import { useEffect, useId, useState } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useAppStore } from '@/store'
import type { ChatReleaseRef } from '../../../../shared/chat-plugin/chat-release-status'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { CHAT_BUNDLED_RELEASE_VERSION } from '../chat/chat-release-version'
import { registerChatSlot } from './chat-mounted-slots'
import type { ChatViewModule, ChatViewProps, ChatViewSurface } from './chat-view-contract'
import { readChatReleaseApi, useChatViewSelection } from './chat-view-registry'
import {
  ChatRollbackNotice,
  ChatSlotStatusSurface,
  type AvatarDisabledControls
} from './ChatSlotStatusSurface'

type ChatViewSlotProps = ChatViewProps & {
  surface: ChatViewSurface
  avatarControls?: AvatarDisabledControls
}

type ChatViewRelease = ChatReleaseRef | 'bundled'

const BOUNDARY_SURFACE = { tab: 'terminal-workbench', avatar: 'right-sidebar' } as const

/** Reports an installed release's render error to main once, and shows the error surface meanwhile. */
function ChatViewFailure(props: {
  release: ChatViewRelease
  error: Error | null
  reset: () => void
  surface: ChatViewSurface
  sessionId: string
  target: RuntimeClientTarget
  avatarControls?: AvatarDisabledControls
}): React.JSX.Element {
  const { release, error, reset, ...surfaceProps } = props
  const releaseId = release === 'bundled' ? null : release.releaseId
  const message = error?.message ?? ''
  useEffect(() => {
    if (releaseId !== null) {
      void readChatReleaseApi()?.reportFailure(releaseId, 'render-error', message)
    }
  }, [releaseId, message])
  return <ChatSlotStatusSurface state="error" onRetry={reset} {...surfaceProps} />
}

/**
 * The host-owned place a chat renders: the selected release's view inside an error boundary, or a
 * status surface when Chat is off, still loading or could not load.
 */
export function ChatViewSlot(props: ChatViewSlotProps): React.JSX.Element {
  const {
    surface,
    avatarControls,
    sessionId,
    target,
    focusRequest: requestedFocus,
    ...view
  } = props
  const enabled = useAppStore((state) => state.settings?.chatPluginEnabled !== false)
  const selection = useChatViewSelection(surface)
  const slotId = useId()
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const module = selection.kind === 'view' ? selection.module : null
  const [shownModule, setShownModule] = useState<ChatViewModule | null>(module)
  const [focusHandoff, setFocusHandoff] = useState(0)

  if (module !== shownModule) {
    setShownModule(module)
    if (module !== null && shownModule !== null) {
      // the swap unmounts the focused composer, so the new view is asked for focus; a swap made
      // elsewhere clears the request so an older one doesn't pull focus into the new view
      setFocusHandoff(root?.contains(document.activeElement) ? focusHandoff + 1 : 0)
    }
  }

  useEffect(() => {
    if (root === null) {
      return undefined
    }
    return registerChatSlot({
      slotId,
      surface,
      sessionId,
      target,
      hasFocus: () => root.contains(document.activeElement)
    })
  }, [root, slotId, surface, sessionId, target])

  const release = selection.kind === 'view' ? selection.release : null
  const releaseId = release === null || release === 'bundled' ? 'bundled' : release.releaseId
  const version =
    release === null || release === 'bundled' ? CHAT_BUNDLED_RELEASE_VERSION : release.version

  let content: React.ReactNode
  if (!enabled) {
    content = (
      <ChatSlotStatusSurface
        state="disabled"
        surface={surface}
        sessionId={sessionId}
        target={target}
        avatarControls={avatarControls}
      />
    )
  } else if (selection.kind === 'loading' || release === null) {
    content = (
      <ChatSlotStatusSurface
        state="loading"
        surface={surface}
        sessionId={sessionId}
        target={target}
        avatarControls={avatarControls}
      />
    )
  } else {
    const { ChatView } = selection.module
    content = (
      <>
        <ChatRollbackNotice />
        <div className="relative flex min-h-0 flex-1 flex-col">
          <RecoverableRenderErrorBoundary
            boundaryId="chat-plugin.view"
            surface={BOUNDARY_SURFACE[surface]}
            resetKey={releaseId}
            fallback={({ error, reset }) => (
              <ChatViewFailure
                release={release}
                error={error}
                reset={reset}
                surface={surface}
                sessionId={sessionId}
                target={target}
                avatarControls={avatarControls}
              />
            )}
          >
            <ChatView
              {...view}
              sessionId={sessionId}
              target={target}
              focusRequest={(requestedFocus ?? 0) + focusHandoff}
            />
          </RecoverableRenderErrorBoundary>
        </div>
      </>
    )
  }

  return (
    <div
      ref={setRoot}
      data-chat-view-release={releaseId}
      data-chat-view-version={version}
      data-chat-view-surface={surface}
      className="flex h-full min-h-0 w-full min-w-0 flex-col"
    >
      {content}
    </div>
  )
}
