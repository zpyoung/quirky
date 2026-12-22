import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { readPluginChatViewApi, reloadPluginChatViews } from '@/lib/plugin-chat-view-directory'
import { pluginChatViewReasonText } from '@/lib/plugin-chat-view-reason'
import { useAppStore } from '@/store'
import { usePluginApprovalRequest } from '../settings/plugin-approval-request'
import { dismissPluginChatViewNotice, retryPluginChatView } from './plugin-chat-view-failures'
import type { PluginChatViewNoticeState } from './plugin-chat-view-selection'
import type { PluginChatViewListEntry } from '../../../../shared/plugins/plugin-chat-view'

function reviewPluginChatView(entry: PluginChatViewListEntry): void {
  usePluginApprovalRequest.setState({
    request: { pluginKey: entry.pluginKey, subject: { kind: 'view', id: entry.viewId } }
  })
  const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
  openSettingsPage()
  openSettingsTarget({ pane: 'plugins', repoId: null, sectionId: 'plugins' })
}

function NoticeAction({
  sessionId,
  notice
}: {
  sessionId: string
  notice: PluginChatViewNoticeState
}): React.JSX.Element | null {
  const { entry, reason } = notice
  if (reason === 'unchecked') {
    return (
      <Button type="button" variant="outline" size="xs" onClick={reloadPluginChatViews}>
        {translate('components.chatPlugin.pluginView.tryAgain', 'Try again')}
      </Button>
    )
  }
  if (!entry) {
    return null
  }
  if (reason === 'crashed' || reason === 'load-error') {
    const entryUrl = entry.state === 'ready' ? entry.view.entryUrl : undefined
    return (
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() => retryPluginChatView(sessionId, entry.viewKey, entryUrl)}
      >
        {translate('components.chatPlugin.pluginView.tryAgain', 'Try again')}
      </Button>
    )
  }
  if (reason === 'pending' || reason === 'declined' || reason === 'changed') {
    return (
      <Button type="button" variant="outline" size="xs" onClick={() => reviewPluginChatView(entry)}>
        {translate('components.chatPlugin.pluginView.review', 'Review')}
      </Button>
    )
  }
  if (reason === 'froze' || reason === 'crashed-window') {
    return (
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() => void readPluginChatViewApi()?.turnOnChatView(entry.viewKey)}
      >
        {translate('components.chatPlugin.pluginView.turnOn', 'Turn view on')}
      </Button>
    )
  }
  return null
}

/** Says above the built-in view why a wanted plugin view isn't the one drawing. */
export function PluginChatViewNotice({
  sessionId,
  notice
}: {
  sessionId: string
  notice: PluginChatViewNoticeState
}): React.JSX.Element {
  const [showDetail, setShowDetail] = useState(false)
  return (
    <div
      role="status"
      data-plugin-chat-view-notice={notice.reason}
      className="shrink-0 border-b border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">
          {pluginChatViewReasonText(notice.reason, notice.pluginName, 'this-chat')}
        </span>
        <NoticeAction sessionId={sessionId} notice={notice} />
        {notice.detail ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={showDetail}
            onClick={() => setShowDetail(!showDetail)}
          >
            {translate('components.chatPlugin.pluginView.details', 'Details')}
          </Button>
        ) : null}
        {notice.reason === 'crashed' ? null : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => dismissPluginChatViewNotice(sessionId, notice)}
          >
            {translate('components.native-chat.notices.dismiss', 'Dismiss')}
          </Button>
        )}
      </div>
      {showDetail && notice.detail ? (
        <pre className="scrollbar-sleek mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
          {notice.detail}
        </pre>
      ) : null}
    </div>
  )
}
