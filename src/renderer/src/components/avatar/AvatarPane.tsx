import { useEffect, useMemo, useRef, useState } from 'react'
import { ChatViewSlot } from '@/components/chat-plugin/ChatViewSlot'
import { useBotsAvailable, useBotsStore } from '@/components/bots/use-bots-state'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { isStructuredTab } from '../../../../shared/structured-agent-session-tab'
import type { AvatarThreadResult } from '../../../../shared/rpc-contract/avatar-params'
import { avatarPaneState } from './avatar-pane-state'
import { avatarActiveRuleCount } from './avatar-rule-rows'
import { AvatarContextChip } from './AvatarContextChip'
import { AvatarDownBanner } from './AvatarDownBanner'
import { AvatarEmptyState } from './AvatarEmptyState'
import { AvatarPaneHeader } from './AvatarPaneHeader'
import { useNextSendScreenContext } from './use-screen-context'
import type { AvatarFeed } from './blocks/avatar-block-feed'
import { avatarAvailability, refreshAvatarState, useAvatarState } from './use-avatar-state'

// SAFETY: the fallback is the local Avatar owner, never the currently selected workspace host.
const LOCAL_TARGET = { kind: 'local' } as const

/** Each time the pane becomes visible, a new focus request for its composer. */
function useFocusOnReveal(visible: boolean): number {
  const [request, setRequest] = useState(0)
  const wasVisible = useRef(false)
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setRequest((n) => n + 1)
    }
    wasVisible.current = visible
  }, [visible])
  return request
}

function AvatarChat({
  thread,
  engine,
  visible,
  focused,
  readOnly,
  header,
  needsYou,
  feed
}: {
  thread: AvatarThreadResult
  engine: string | null
  visible: boolean
  focused: boolean
  readOnly: boolean
  header: React.ReactNode
  needsYou: number
  feed: AvatarFeed
}): React.JSX.Element {
  const tab = useAppStore((s) =>
    (s.unifiedTabsByWorktree[thread.worktreeId] ?? []).find(
      (candidate) => candidate.id === thread.tabId && isStructuredTab(candidate)
    )
  )
  const owner = useAppStore((s) => (tab ? structuredAgentSessionOwnerForTab(s, tab) : null))
  const target = useMemo(
    () => (owner ? structuredAgentSessionTargetForHost(owner) : null) ?? LOCAL_TARGET,
    [owner]
  )
  const focusRequest = useFocusOnReveal(visible && focused && !readOnly)
  const screen = useNextSendScreenContext()
  return (
    <ChatViewSlot
      key={thread.sessionId}
      surface="avatar"
      avatarControls={{ header }}
      tabId={thread.tabId}
      sessionId={thread.sessionId}
      target={target}
      agent={tab?.agentSessionAgent ?? engine ?? 'claude'}
      isVisible={visible}
      isFocusedGroup={focused}
      avatar={{
        header,
        readOnly,
        aboveComposer:
          !readOnly && screen.context ? (
            <AvatarContextChip context={screen.context} onClear={screen.clear} />
          ) : undefined,
        emptyState: <AvatarEmptyState needsYou={needsYou} />,
        takeMessagePrefix: screen.takeEnvelope,
        peekMessagePrefix: screen.peekEnvelope,
        focusRequest,
        feed
      }}
    />
  )
}

/** The composer while the avatar is down: shown, so the pane keeps its shape, and disabled. */
function DisabledComposer(): React.JSX.Element {
  return (
    <div className="flex shrink-0 items-end gap-2 border-t border-border px-3 py-2">
      <Textarea
        disabled
        rows={2}
        aria-label={translate('components.avatar.composer.label', 'Message the avatar')}
        placeholder={translate('components.avatar.composer.disabled', "The avatar isn't running")}
        className="min-h-0 resize-none"
      />
      <Button size="sm" disabled>
        {translate('components.avatar.composer.send', 'Send')}
      </Button>
    </div>
  )
}

/** The pinned workspace conversation. Visibility and keyboard focus belong to the host surface. */
export default function AvatarPane({
  visible,
  focused
}: {
  visible: boolean
  focused: boolean
}): React.JSX.Element {
  const data = useAvatarState({ detail: true })
  const { state, rules, log, thread, readError } = data
  const enabled = useAppStore((s) => s.settings?.avatar?.enabled === true)
  const availability = avatarAvailability(data, enabled)
  useBotsAvailable(visible)
  const botDrafts = useBotsStore((state) => state.list?.drafts)
  const configuredEngine = useAppStore((s) => s.settings?.avatar?.engine.agent ?? null)
  const paneState =
    availability === 'stopped' ? 'down' : avatarPaneState({ state, configuredEngine, log })
  const ruleCount = avatarActiveRuleCount(rules)
  const header = (
    <AvatarPaneHeader
      session={state?.session ?? null}
      unreachable={Boolean(readError)}
      ruleCount={ruleCount}
    />
  )
  const readable = availability !== 'unavailable' && availability !== 'off' && thread !== null
  const readOnly = availability !== 'running'
  const feed = useMemo<AvatarFeed>(
    () => ({ state, rules, log, ...(botDrafts ? { botDrafts } : {}), refresh: refreshAvatarState }),
    [state, rules, log, botDrafts]
  )

  return (
    <div
      data-testid="avatar-pane"
      data-avatar-pane-state={paneState}
      data-avatar-availability={availability}
      className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col"
    >
      {readable ? (
        <>
          <AvatarChat
            thread={thread}
            engine={state?.session.engine ?? null}
            visible={visible}
            focused={focused}
            readOnly={readOnly}
            header={
              <>
                {header}
                {availability === 'stopped' ? (
                  <AvatarDownBanner
                    readError={readError}
                    reason={state?.session.downReason ?? null}
                    showDirectItems={false}
                  />
                ) : null}
              </>
            }
            needsYou={state?.needsYou ?? 0}
            feed={feed}
          />
          {readOnly ? <DisabledComposer /> : null}
        </>
      ) : (
        <>
          {header}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {availability === 'stopped' || availability === 'off' ? (
              <AvatarDownBanner reason={state?.session.downReason ?? null} readError={readError} />
            ) : (
              <p className="px-3 py-3 text-sm text-muted-foreground">
                {availability === 'unavailable'
                  ? translate(
                      'components.avatar.pane.unavailable',
                      'Avatar is unavailable on this host.'
                    )
                  : translate('components.avatar.pane.starting', 'The avatar is starting…')}
              </p>
            )}
          </div>
          <DisabledComposer />
        </>
      )}
    </div>
  )
}
