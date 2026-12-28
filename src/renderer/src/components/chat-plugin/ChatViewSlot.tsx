import { Suspense, useEffect, useId, useState } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { lazyWithRetry } from '@/lib/lazy-with-retry'
import { useAppStore } from '@/store'
import type { ChatReleaseRef } from '../../../../shared/chat-plugin/chat-release-status'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { chatViewModule } from '../chat/chat-view-entry'
import { CHAT_BUNDLED_RELEASE_VERSION } from '../chat/chat-release-version'
import { registerChatSlot } from './chat-mounted-slots'
import type { ChatViewModule, ChatViewProps, ChatViewSurface } from './chat-view-contract'
import { readChatReleaseApi, useChatViewSelection } from './chat-view-registry'
import {
  ChatRollbackNotice,
  ChatSlotStatusSurface,
  type AvatarDisabledControls
} from './ChatSlotStatusSurface'
import { LiveChatAgentWatch } from './LiveChatAgentWatch'
import { PluginChatViewMenu } from './PluginChatViewMenu'
import { PluginChatViewNotice } from './PluginChatViewNotice'
import { usePluginChatView } from './use-plugin-chat-view'

// Lazy: the view kit is needed only where a plugin's view draws a chat.
const PluginChatViewStage = lazyWithRetry(() => import('./PluginChatViewStage'))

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
 * The host-owned place a chat renders: the plugin view chosen for it, else the selected release's
 * view, each inside an error boundary, or a status surface when Chat is off, still loading or could
 * not load.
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
  const selected = useChatViewSelection(surface)
  // Older signed views do not understand readOnly. Keep downtime history host-owned.
  const selection = view.avatar?.readOnly
    ? ({ kind: 'view', module: chatViewModule, release: 'bundled' } satisfies typeof selected)
    : selected
  const slotId = useId()
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const plugin = usePluginChatView({
    eligible: enabled && surface === 'tab' && view.avatar === undefined,
    sessionId,
    tabAgent: view.agent
  })
  const builtIn = selection.kind === 'view' ? selection.module : null
  const module = plugin.view?.view.entryUrl ?? builtIn
  const [shownModule, setShownModule] = useState<ChatViewModule | string | null>(module)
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

  const canRequestFocus = view.isVisible && view.isFocusedGroup && !view.avatar?.readOnly
  const chat = {
    ...view,
    avatar: view.avatar && !canRequestFocus ? { ...view.avatar, focusRequest: 0 } : view.avatar,
    sessionId,
    target,
    focusRequest: canRequestFocus ? (requestedFocus ?? 0) + focusHandoff : 0
  }
  const loading = (
    <ChatSlotStatusSurface
      state="loading"
      surface={surface}
      sessionId={sessionId}
      target={target}
      avatarControls={avatarControls}
    />
  )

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
  } else if (plugin.view) {
    content = (
      <Suspense fallback={loading}>
        <PluginChatViewStage
          key={`${sessionId}\0${plugin.view.viewKey}\0${plugin.view.view.entryUrl}`}
          entry={plugin.view}
          chat={chat}
        />
      </Suspense>
    )
  } else if (plugin.waiting || selection.kind === 'loading' || release === null) {
    content = loading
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
            <ChatView {...chat} />
          </RecoverableRenderErrorBoundary>
        </div>
      </>
    )
  }

  return (
    <div
      ref={setRoot}
      data-chat-view-release={plugin.view ? undefined : releaseId}
      data-chat-view-version={plugin.view ? undefined : version}
      data-plugin-chat-view={plugin.view?.viewKey}
      data-chat-view-surface={surface}
      className="flex h-full min-h-0 w-full min-w-0 flex-col"
    >
      {plugin.watchAgent ? (
        <LiveChatAgentWatch
          sessionId={sessionId}
          target={target}
          tabAgent={view.agent}
          onAgent={plugin.watchAgent}
        />
      ) : null}
      {plugin.hasMenu ? (
        <PluginChatViewMenu
          views={plugin.choosable}
          current={plugin.view}
          agent={plugin.agent}
          target={target}
          onChoose={plugin.choose}
        />
      ) : null}
      {plugin.notice ? <PluginChatViewNotice sessionId={sessionId} notice={plugin.notice} /> : null}
      {content}
    </div>
  )
}
