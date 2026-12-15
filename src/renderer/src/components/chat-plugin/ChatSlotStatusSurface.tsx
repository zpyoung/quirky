import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useStructuredAgentSession } from '@/components/native-chat/use-structured-agent-session'
import { nativeChatStructuredStopControls } from '@/components/native-chat/native-chat-structured-stop-controls'
import {
  useStructuredAgentSessionHostStopping,
  useStructuredAgentSessionStatusSummary
} from '@/components/native-chat/StructuredAgentSessionStatusBridge'
import type { AgentType } from '../../../../shared/agent-status-types'
import type { ChatReleaseRef } from '../../../../shared/chat-plugin/chat-release-status'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { CHAT_BUNDLED_RELEASE_VERSION } from '../chat/chat-release-version'
import type { ChatViewSurface } from './chat-view-contract'
import { dismissChatViewRollbackNotice, useChatViewRollbackNotice } from './chat-view-registry'
import { openChatPluginSettings } from './open-chat-plugin-settings'

export type ChatSlotStatus = 'disabled' | 'loading' | 'error'

export type AvatarDisabledControls = { header: ReactNode }

function useHostLabel(target: RuntimeClientTarget): string {
  const environmentName = useAppStore((state) =>
    target.kind === 'environment'
      ? state.runtimeEnvironments.find(({ id }) => id === target.environmentId)?.name
      : undefined
  )
  return environmentName ?? translate('components.chatPlugin.slot.thisMac', 'this Mac')
}

/** Stop for a session whose chat is off, through the same controller the chat's Stop control uses. */
function DisabledStopTurn(props: {
  sessionId: string
  target: RuntimeClientTarget
  agent: AgentType
}): React.JSX.Element {
  const { sessionId, target, agent } = props
  const hostStopping = useStructuredAgentSessionHostStopping(sessionId, target)
  const controller = useStructuredAgentSession({
    sessionId,
    target,
    agent,
    isVisible: true,
    hostStopping
  })
  const { composer } = nativeChatStructuredStopControls(controller, hostStopping)
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={composer.onStop === undefined || composer.isStopping}
      onClick={composer.onStop}
    >
      {translate('components.chatPlugin.slot.stopTurn', 'Stop turn')}
    </Button>
  )
}

function PluginSettingsButton(): React.JSX.Element {
  return (
    <Button type="button" variant="outline" size="sm" onClick={openChatPluginSettings}>
      {translate('components.chatPlugin.slot.pluginSettings', 'Plugin settings')}
    </Button>
  )
}

function DisabledBody(props: {
  surface: ChatViewSurface
  sessionId: string
  target: RuntimeClientTarget
}): React.JSX.Element {
  const { surface, sessionId, target } = props
  const { summary } = useStructuredAgentSessionStatusSummary(sessionId, target)
  const host = useHostLabel(target)
  const working = summary?.status === 'working'
  let detail: string
  if (surface === 'avatar') {
    detail = working
      ? translate(
          'components.chatPlugin.avatar.disabledWorking',
          'Avatar is working. Enable Chat to send a message.'
        )
      : translate(
          'components.chatPlugin.avatar.disabledIdle',
          'Enable Chat to send Avatar a message.'
        )
  } else {
    detail = working
      ? translate('components.chatPlugin.slot.disabledWorking', 'Agent working on {{host}}.', {
          host
        })
      : translate(
          'components.chatPlugin.slot.disabledIdle',
          'Your session and draft are still here.'
        )
  }
  return (
    <>
      <div className="space-y-1">
        <div className="font-medium text-foreground">
          {translate('components.chatPlugin.slot.disabledTitle', 'Chat is disabled.')}
        </div>
        <div className="text-xs">{detail}</div>
      </div>
      <div className="flex items-center gap-2">
        {working && summary ? (
          <DisabledStopTurn sessionId={sessionId} target={target} agent={summary.agent} />
        ) : null}
        <PluginSettingsButton />
      </div>
    </>
  )
}

/** What a chat slot shows in place of the chat: it is off, still opening, or could not load. */
export function ChatSlotStatusSurface(props: {
  state: ChatSlotStatus
  surface: ChatViewSurface
  sessionId: string
  target: RuntimeClientTarget
  onRetry?: () => void
  avatarControls?: AvatarDisabledControls
}): React.JSX.Element {
  const { state, surface, sessionId, target, onRetry, avatarControls } = props
  return (
    <div
      data-chat-slot-status={state}
      className="flex h-full min-h-0 w-full min-w-0 flex-col"
      role={state === 'error' ? 'alert' : undefined}
    >
      {surface === 'avatar' ? avatarControls?.header : null}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
        {state === 'disabled' ? (
          <DisabledBody surface={surface} sessionId={sessionId} target={target} />
        ) : null}
        {state === 'loading' ? (
          <div role="status">
            {translate('components.chatPlugin.slot.loading', 'Opening Chat…')}
          </div>
        ) : null}
        {state === 'error' ? (
          <>
            <div className="space-y-1">
              <div className="font-medium text-foreground">
                {translate('components.chatPlugin.slot.errorTitle', 'Chat couldn’t load.')}
              </div>
              <div className="text-xs">
                {translate(
                  'components.chatPlugin.slot.errorNoPrevious',
                  'No compatible previous version is available.'
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {onRetry ? (
                <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                  {translate('components.chatPlugin.slot.retry', 'Retry')}
                </Button>
              ) : null}
              <PluginSettingsButton />
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
}

function releaseVersion(release: ChatReleaseRef | 'bundled'): string {
  return release === 'bundled' ? CHAT_BUNDLED_RELEASE_VERSION : release.version
}

/** Shown above the transcript after a release failed and an earlier one was restored. */
export function ChatRollbackNotice(): React.JSX.Element | null {
  const notice = useChatViewRollbackNotice()
  if (!notice) {
    return null
  }
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1">
        {translate(
          'components.chatPlugin.slot.rollback',
          'Chat {{failed}} couldn’t open. Restored {{restored}}.',
          {
            failed: notice.failed.version,
            restored: releaseVersion(notice.restored)
          }
        )}
      </span>
      <Button type="button" variant="ghost" size="xs" onClick={openChatPluginSettings}>
        {translate('components.chatPlugin.slot.viewRelease', 'View release')}
      </Button>
      <Button type="button" variant="ghost" size="xs" onClick={dismissChatViewRollbackNotice}>
        {translate('components.native-chat.notices.dismiss', 'Dismiss')}
      </Button>
    </div>
  )
}
