import { memo, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { agentNoUpdateLabel } from '../../../src/shared/agent-row-decay-state'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/runtime-types'
import { withoutNativeChatVisualDirectiveLines } from '../../../src/shared/native-chat-visual-directive'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  agentDisplayLabel,
  agentDotState,
  agentRowTimeAt,
  formatTimeAgo
} from '../worktree/agent-row-display'
import { AgentStateDot } from './AgentStateDot'
import { MobileAgentIcon, MobileChatAgentIcon } from './MobileAgentIcon'
import { mobileChatIdentityOf, mobileChatIdentityText } from './mobile-chat-provider-identity'
import type { AgentChildRowModel } from '../../../src/shared/agent-child-row-model'
import { mobileAgentChildRowText } from '../session/mobile-agent-child-row-text'
import { useSharedNow } from '../hooks/use-now'

export const AGENT_ROW_INDENT_PER_DEPTH = 14

type Props = {
  agent: RuntimeWorktreeAgentRow
  depth: number
  now: number
  // Bold/foreground until the user has visited the worktree, mirroring desktop's
  // unvisited rule (the workspace title and its agent rows share one signal).
  unvisited: boolean
  childRow?: AgentChildRowModel
  isReadOnly?: boolean
  onPress?: (paneKey: string) => void
  trailing?: ReactNode
}

function PromptCacheCountdown({ expiresAt }: { expiresAt: number }) {
  const now = useSharedNow(1_000)
  const seconds = Math.ceil((expiresAt - now) / 1_000)
  if (seconds <= 0) {
    return null
  }
  const countdown = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return (
    <Text style={styles.time} accessibilityLabel={`Prompt cache expires in ${seconds} seconds`}>
      Cache {countdown}
    </Text>
  )
}

// One inline agent row: state dot → identity → last message/prompt → time ago.
// Mirrors desktop DashboardAgentRow's compact in-card layout.
function WorktreeAgentRowComponent({
  agent,
  depth,
  now,
  unvisited,
  childRow,
  isReadOnly,
  onPress,
  trailing
}: Props) {
  useMobileColorScheme()
  const dotState = childRow?.displayState ?? agentDotState(agent, now)
  // A visual line renders only in the transcript; the row shows the words around it, and a reply
  // that is only a visual falls back like an empty one.
  const reply = agent.lastAssistantMessage
  const label = agentDisplayLabel(
    reply
      ? { ...agent, lastAssistantMessage: withoutNativeChatVisualDirectiveLines(reply) }
      : agent,
    now
  )
  const chat = mobileChatIdentityOf(agent)
  const childText = childRow ? mobileAgentChildRowText(childRow, now) : null
  const timeAt = childRow ? childRow.firstObservedAt : agentRowTimeAt(agent)
  // Like desktop, a silent row reports how long since its last update, not when its turn began.
  const ts =
    childRow && timeAt <= 0
      ? ''
      : !childRow && dotState === 'unverifiable'
        ? agentNoUpdateLabel(agent, now)
        : formatTimeAgo(timeAt, now)

  const content = (
    <View style={[styles.row, { paddingLeft: depth * AGENT_ROW_INDENT_PER_DEPTH }]}>
      <AgentStateDot state={dotState} />
      {/* Agent identity logo (Claude/Codex/…), matching the desktop sidebar's
          agent icons instead of a two-letter text code. */}
      {!childRow && chat ? (
        <View accessible accessibilityLabel={mobileChatIdentityText(chat)}>
          <MobileChatAgentIcon engine={chat.engine} size={13} />
        </View>
      ) : !childRow && agent.agentType ? (
        <MobileAgentIcon agentId={agent.agentType} size={13} />
      ) : null}
      <Text style={[styles.label, unvisited && styles.labelUnvisited]} numberOfLines={1}>
        {childText ? (
          <>
            {childText.lead}
            {childText.trail ? ` · ${childText.trail}` : ''}
          </>
        ) : (
          label
        )}
      </Text>
      {!childRow && agent.promptCacheExpiresAt !== undefined && agent.promptCacheExpiresAt > now ? (
        <PromptCacheCountdown expiresAt={agent.promptCacheExpiresAt} />
      ) : null}
      {trailing}
      <Text style={styles.time}>{ts}</Text>
    </View>
  )
  return childRow ? (
    <Pressable
      disabled={isReadOnly || !onPress}
      accessibilityRole="button"
      onPress={(event) => {
        event.stopPropagation()
        onPress?.(agent.paneKey)
      }}
    >
      {content}
    </Pressable>
  ) : (
    content
  )
}

export const WorktreeAgentRow = memo(WorktreeAgentRowComponent)

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: 3
  },
  label: {
    flex: 1,
    fontSize: 11,
    color: colors.textMuted
  },
  labelUnvisited: {
    color: colors.textPrimary,
    fontWeight: '600'
  },
  time: {
    fontSize: 10,
    color: colors.textMuted
  }
}))
