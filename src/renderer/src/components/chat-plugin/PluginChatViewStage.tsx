import { useCallback, useEffect, useState, type ComponentType } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import type { PluginChatViewProps } from '../../../../packages/plugin-sdk/chat-view'
import { ChatViewKitProvider } from '../chat-view-kit/ChatViewKitProvider'
import type { ChatViewProps } from './chat-view-contract'
import {
  recordPluginChatViewCrash,
  recordPluginChatViewLoadFailure
} from './plugin-chat-view-failures'
import { holdPluginChatViewStyle, loadPluginChatView } from './plugin-chat-view-loader'
import { holdPluginChatViewMount } from './plugin-chat-view-mounts'
import type { ReadyPluginChatView } from './plugin-chat-view-selection'
import { PluginChatViewOpening } from './PluginChatViewOpening'
import { PluginChatViewWaiting } from './PluginChatViewWaiting'

/** Reports a mounted view as running, loads it and reports why if it can't. */
function usePluginChatViewModule(
  view: ReadyPluginChatView
): ComponentType<PluginChatViewProps> | null {
  // The parent remounts this for new view code, so the entry read at mount is the one that runs.
  const [entry] = useState(view)
  const [ChatView, setChatView] = useState<ComponentType<PluginChatViewProps> | null>(null)
  useEffect(() => {
    const closed = new AbortController()
    let style: ReturnType<typeof holdPluginChatViewStyle> | null = null
    const mount = holdPluginChatViewMount(entry.viewKey, entry.view.fingerprint)
    const run = async (): Promise<void> => {
      await mount.reported
      if (closed.signal.aborted) {
        return
      }
      const result = await loadPluginChatView(entry, closed.signal)
      if (closed.signal.aborted) {
        return
      }
      if (!result.ok) {
        recordPluginChatViewLoadFailure(entry.view.entryUrl, result.problem)
        return
      }
      if (entry.view.styleUrl) {
        style = holdPluginChatViewStyle(entry.view.styleUrl)
        await style.loaded
      }
      if (!closed.signal.aborted) {
        setChatView(() => result.ChatView)
      }
    }
    void run().catch((error: unknown) => {
      if (!closed.signal.aborted) {
        recordPluginChatViewLoadFailure(entry.view.entryUrl, {
          reason: 'load-error',
          detail: error instanceof Error ? error.message : String(error)
        })
      }
    })
    return () => {
      closed.abort()
      mount.release()
      style?.release()
    }
  }, [entry])
  return ChatView
}

function ReportCrash({
  error,
  onCrash
}: {
  error: Error | null
  onCrash: (detail: string) => void
}) {
  const detail = error?.message ?? ''
  useEffect(() => onCrash(detail), [detail, onCrash])
  return null
}

/** One chat drawn by a plugin's view, handed back if the view crashes or keeps the chat waiting. */
export default function PluginChatViewStage({
  entry,
  chat
}: {
  entry: ReadyPluginChatView
  chat: ChatViewProps
}): React.JSX.Element {
  const ChatView = usePluginChatViewModule(entry)
  const [Opening] = useState(
    () =>
      function Opening() {
        return <PluginChatViewOpening name={entry.pluginName} />
      }
  )
  const { sessionId, target } = chat
  const onCrash = useCallback(
    (detail: string) => recordPluginChatViewCrash(sessionId, entry, detail),
    [sessionId, entry]
  )
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="chat-plugin.plugin-view"
      surface="terminal-workbench"
      // A plugin's crash is not one of Quirky's to report.
      reportAsCrash={false}
      fallback={({ error }) => <ReportCrash error={error} onCrash={onCrash} />}
    >
      <div
        data-native-chat-root="true"
        data-chat-view=""
        // Contained, so a view can't paint over the slot's View menu and notices.
        className="relative isolate flex min-h-0 flex-1 flex-col [contain:paint]"
      >
        <ChatViewKitProvider
          {...chat}
          View={ChatView ?? Opening}
          waiting={
            <PluginChatViewWaiting sessionId={sessionId} target={target} onOverdue={onCrash} />
          }
        />
      </div>
    </RecoverableRenderErrorBoundary>
  )
}
