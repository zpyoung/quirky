import { useEffect, useMemo, useRef, useState } from 'react'
import { ChatSession } from '@/components/chat/session/ChatSession'
import { useBotsAvailable, useBotsStore } from '@/components/bots/use-bots-state'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { countNeedsYou, needsYouItemView } from '../../../../shared/needs-you/needs-you-types'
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
  feed
}: {
  thread: AvatarThreadResult
  engine: string | null
  sidebarOpen: boolean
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
  const paneRevealed = usePaneRevealed(thread)
  const isVisible = sidebarOpen && !paneRevealed
  const focusRequest = useFocusOnReveal(isVisible)
  const screen = useNextSendScreenContext()
  return (
    <ChatSession
      key={thread.sessionId}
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

/**
 * The avatar's right-sidebar pane: its chat mounted beside whatever view is open, with its header,
 * the screen-context chip, and the down banner with direct items when it isn't running.
 */
export default function AvatarPane({ sidebarOpen }: { sidebarOpen: boolean }): React.JSX.Element {
  const { state, rules, log, thread } = useAvatarState({ detail: true })
  useBotsAvailable(sidebarOpen)
  const botDrafts = useBotsStore((state) => state.list?.drafts)
  const configuredEngine = useAppStore((s) => s.settings?.avatar?.engine.agent ?? null)
  const paneState = avatarPaneState({ state, configuredEngine, log })
  // Shared Needs-you counting from the items themselves: blocking items with you count,
  // held and informational updates never do, whatever count the host reported.
  const needsYou = countNeedsYou((state?.items ?? []).map(needsYouItemView))
  const ruleCount = avatarActiveRuleCount(rules)
  const header = <AvatarPaneHeader session={state?.session ?? null} ruleCount={ruleCount} />
  const live = paneState !== 'down' && thread !== null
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
      {live ? (
        <AvatarChat
          thread={thread}
          engine={state?.session.engine ?? null}
          sidebarOpen={sidebarOpen}
          header={header}
          needsYou={needsYou}
          feed={feed}
        />
      ) : (
        <>
          {header}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {paneState === 'down' && state !== null ? (
              <AvatarDownBanner reason={state?.session.downReason ?? null} />
            ) : (
              <p className="px-3 py-3 text-sm text-muted-foreground">
                {translate('components.avatar.pane.starting', 'The avatar is starting…')}
              </p>
            )}
          </div>
          <DisabledComposer />
        </>
      )}
    </div>
  )
}
