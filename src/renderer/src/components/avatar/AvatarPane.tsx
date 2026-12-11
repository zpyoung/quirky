import { useEffect, useMemo, useRef, useState } from 'react'
import { ChatSession } from '@/components/chat/session/ChatSession'
import { useAvatarBotDrafts } from '@/components/bots/use-bots-state'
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
import { avatarPaneNotice, avatarPaneState } from './avatar-pane-state'
import { avatarActiveRuleCount } from './avatar-rule-rows'
import { AvatarContextChip } from './AvatarContextChip'
import { AvatarDownBanner } from './AvatarDownBanner'
import { AvatarEmptyState } from './AvatarEmptyState'
import { AvatarPaneHeader } from './AvatarPaneHeader'
import { useNextSendScreenContext } from './use-screen-context'
import type { AvatarFeed } from './blocks/avatar-block-feed'
import { refreshAvatarState, useAvatarState } from './use-avatar-state'

const LOCAL_TARGET = { kind: 'local' } as const

/** The home workspace is showing the avatar's tab in its own pane, so the sidebar mount stays hidden. */
function usePaneRevealed(thread: AvatarThreadResult): boolean {
  return useAppStore(
    (s) =>
      s.activeView === 'terminal' &&
      s.activeWorktreeId === thread.worktreeId &&
      (s.groupsByWorktree[thread.worktreeId] ?? []).some(
        (group) =>
          group.id === s.activeGroupIdByWorktree[thread.worktreeId] &&
          group.activeTabId === thread.tabId
      )
  )
}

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
  sidebarOpen,
  header,
  needsYou,
  feed,
  historyScope
}: {
  thread: AvatarThreadResult
  engine: string | null
  sidebarOpen: boolean
  header: React.ReactNode
  needsYou: number
  feed: AvatarFeed
  historyScope: string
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
  const paneRevealed = usePaneRevealed(thread)
  const isVisible = sidebarOpen && !paneRevealed
  const focusRequest = useFocusOnReveal(isVisible)
  const screen = useNextSendScreenContext()
  return (
    <ChatSession
      tabId={thread.tabId}
      sessionId={thread.sessionId}
      target={target}
      agent={tab?.agentSessionAgent ?? engine ?? 'claude'}
      isVisible={isVisible}
      isFocusedGroup={false}
      avatar={{
        header,
        aboveComposer: screen.context ? (
          <AvatarContextChip context={screen.context} onClear={screen.clear} />
        ) : undefined,
        emptyState: <AvatarEmptyState needsYou={needsYou} />,
        takeMessagePrefix: screen.takeEnvelope,
        focusRequest,
        feed,
        historyScope
      }}
    />
  )
}

function DisabledComposer({ placeholder }: { placeholder: string }): React.JSX.Element {
  return (
    <div className="flex shrink-0 items-end gap-2 border-t border-border px-3 py-2">
      <Textarea
        disabled
        rows={2}
        aria-label={translate('components.avatar.composer.label', 'Message the avatar')}
        placeholder={placeholder}
        className="min-h-0 resize-none"
      />
      <Button size="sm" disabled>
        {translate('components.avatar.composer.send', 'Send')}
      </Button>
    </div>
  )
}

/**
 * The avatar's right-sidebar pane: its chat mounted beside whatever view is open, with its header,
 * the screen-context chip, and the down banner with direct items when it isn't running.
 */
export default function AvatarPane({ sidebarOpen }: { sidebarOpen: boolean }): React.JSX.Element {
  const { state, rules: rulesRead, log, thread, runtimeId } = useAvatarState({ detail: true })
  const rules = rulesRead.kind === 'ready' ? rulesRead.result : null
  const botDrafts = useAvatarBotDrafts(runtimeId, thread, sidebarOpen)
  const configuredEngine = useAppStore((s) => s.settings?.avatar?.engine.agent ?? null)
  const paneState = avatarPaneState({ state, thread, configuredEngine, log })
  const notice = avatarPaneNotice(paneState)
  const ruleCount = avatarActiveRuleCount(rules)
  const header = (
    <AvatarPaneHeader
      session={state?.session ?? null}
      subtitle={notice?.subtitle ?? null}
      ruleCount={ruleCount}
    />
  )
  const historyScope =
    thread && JSON.stringify([runtimeId, thread.sessionId, thread.tabId, thread.worktreeId])
  const feed = useMemo<AvatarFeed>(
    () => ({ state, rules, log, ...(botDrafts ? { botDrafts } : {}), refresh: refreshAvatarState }),
    [state, rules, log, botDrafts]
  )

  return (
    <div
      data-testid="avatar-pane"
      data-avatar-pane-state={paneState}
      className="flex h-full min-h-0 flex-col"
    >
      {notice ? (
        <>
          {header}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {notice.kind === 'down' ? (
              <AvatarDownBanner reason={state?.session.downReason ?? null} />
            ) : (
              <p role="status" className="px-3 py-3 text-sm text-muted-foreground">
                {notice.body}
              </p>
            )}
          </div>
          <DisabledComposer placeholder={notice.placeholder} />
        </>
      ) : (
        thread &&
        historyScope && (
          <AvatarChat
            key={historyScope}
            thread={thread}
            historyScope={historyScope}
            engine={state?.session.engine ?? null}
            sidebarOpen={sidebarOpen}
            header={header}
            needsYou={state?.needsYou ?? 0}
            feed={feed}
          />
        )
      )}
    </div>
  )
}
