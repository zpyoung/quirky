import { useContext } from 'react'
import { Pressable, Text, View, type ViewStyle } from 'react-native'
import { Bot, ChevronRight } from 'lucide-react-native'
import {
  formatSubagentTokens,
  nativeChatSubagentGroupHeader,
  sayNativeChatSubagentGroupEnglish as say,
  subagentStateLabel
} from '../../../src/shared/native-chat-subagent-group-header'
import { normalizeSubagentState } from '../../../src/shared/native-chat-subagent-summary'
import { nativeChatSubagentPreview } from '../../../src/shared/native-chat-subagent-details'
import { formatNativeChatDuration } from '../../../src/shared/native-chat-turn-status'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentGroupBlock,
  NativeChatSubagentState
} from '../../../src/shared/native-chat-types'
import { useNow } from '../hooks/use-now'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileNativeChatSubagentDetailsContext } from './mobile-native-chat-subagent-details-context'

// Desktop's StatusDot tones: the working and failed states speak; every settled one stays muted.
function stateDotStyle(state: NativeChatSubagentState): ViewStyle {
  switch (state) {
    case 'working':
      return { backgroundColor: colors.textPrimary }
    case 'failed':
      return { backgroundColor: colors.statusRed }
    case 'idle':
      return { backgroundColor: colors.textMuted, opacity: 0.4 }
    case 'completed':
      return { backgroundColor: colors.textMuted, opacity: 0.6 }
    case 'stopped':
    case 'unverifiable':
      return { backgroundColor: colors.textMuted }
  }
}

/** Leaf so the 1 s clock re-renders only the digits, never the row or its message. */
function Elapsed({
  startedAt,
  settledAt,
  counting
}: {
  startedAt: number
  settledAt: number | null
  counting: boolean
}): React.JSX.Element {
  const now = useNow(1_000, counting)
  const end = counting ? now : (settledAt ?? now)
  return <>{formatNativeChatDuration(Math.max(0, (end - startedAt) / 1000))}</>
}

function SubagentEntry({ agent }: { agent: NativeChatSubagentEntry }) {
  useMobileColorScheme()
  const details = useContext(MobileNativeChatSubagentDetailsContext)
  const state = normalizeSubagentState(agent.state)
  const { model, role, tool, reply } = nativeChatSubagentPreview(agent, details?.get(agent.id))
  const facts = [role, model].filter(Boolean).join(' · ')
  const hint = tool ?? reply
  const end = state === 'working' ? null : agent.settledAt
  return (
    <View testID="subagent-group-entry" style={styles.entry}>
      <View style={styles.entryHeading}>
        <View style={[styles.dot, stateDotStyle(state)]} />
        <Text style={[styles.entryLabel, state === 'idle' && styles.entryLabelIdle]}>
          {agent.label}
        </Text>
        <Text style={styles.entryState}>
          {subagentStateLabel(state, 1, 1, say)}
          {agent.tokens !== undefined ? ` · ${formatSubagentTokens(agent.tokens)}` : null}
          {agent.startedAt !== undefined && end !== undefined ? (
            <>
              {' '}
              ·{' '}
              <Elapsed startedAt={agent.startedAt} settledAt={end} counting={state === 'working'} />
            </>
          ) : null}
        </Text>
      </View>
      {facts ? <Text style={styles.detail}>{facts}</Text> : null}
      {hint ? (
        <Text style={styles.detail} numberOfLines={3}>
          {hint}
        </Text>
      ) : null}
    </View>
  )
}

/** A lone child has its own row; larger groups keep their transcript-held disclosure. */
export function MobileNativeChatSubagentGroup({
  block,
  open,
  onToggle
}: {
  block: NativeChatSubagentGroupBlock
  /** Held by the transcript, keyed by group, so a recycled list row keeps it. */
  open: boolean
  onToggle?: (groupId: string) => void
}): React.JSX.Element | null {
  useMobileColorScheme()
  const header = nativeChatSubagentGroupHeader(block.agents, say)
  if (header.total === 0) {
    return null
  }
  if (block.agents.length === 1) {
    return (
      <View testID="subagent-group" style={styles.group}>
        <SubagentEntry agent={block.agents[0]!} />
      </View>
    )
  }
  const { working, headline, verdictState, verdict, alertState, alert, clockStartedAt } = header
  // Spoken whole, as the live line's is: a working group's clock would otherwise make the live
  // region re-read the row every second (nested Text spans cannot opt out on their own).
  const settledElapsed =
    !working && clockStartedAt !== null && header.settledAt !== null
      ? formatNativeChatDuration(Math.max(0, (header.settledAt - clockStartedAt) / 1000))
      : null
  const accessibilityLabel = [
    headline,
    alert === null ? verdict : `${verdict} +${alert}`,
    settledElapsed,
    header.tokens
  ]
    .filter((part): part is string => part !== null)
    .join(' · ')
  return (
    <View testID="subagent-group" style={styles.group}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={accessibilityLabel}
        hitSlop={6}
        style={({ pressed }) => [styles.header, pressed && styles.pressed]}
        onPress={() => onToggle?.(block.groupId)}
      >
        <Bot size={14} color={colors.textMuted} strokeWidth={2} />
        <View style={[styles.dot, stateDotStyle(alertState ?? verdictState)]} />
        <Text style={[styles.headline, working && styles.headlineWorking]}>{headline}</Text>
        {/* Wraps under itself rather than pushing the headline or chevron out of a phone row. */}
        <Text style={styles.verdict}>
          {verdict}
          {alert === null ? null : ` +${alert}`}
          {clockStartedAt !== null ? (
            <>
              {' · '}
              <Elapsed startedAt={clockStartedAt} settledAt={header.settledAt} counting={working} />
            </>
          ) : null}
          {header.tokens !== null ? ` · ${header.tokens}` : null}
        </Text>
        <View style={open ? styles.caretOpen : undefined}>
          <ChevronRight size={14} color={colors.textMuted} strokeWidth={2} />
        </View>
      </Pressable>
      {open ? (
        <View style={styles.expandedEntries}>
          {block.agents.map((agent) => (
            <SubagentEntry key={agent.id} agent={agent} />
          ))}
        </View>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  group: {
    paddingVertical: spacing.xs
  },
  header: {
    minHeight: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  pressed: {
    opacity: 0.6
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  headline: {
    flexShrink: 0,
    maxWidth: '60%',
    color: colors.textMuted,
    fontSize: typography.bodySize
  },
  headlineWorking: {
    color: colors.textPrimary
  },
  verdict: {
    flex: 1,
    minWidth: 0,
    textAlign: 'right',
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  entryState: {
    flex: 1,
    minWidth: 0,
    textAlign: 'right',
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  caretOpen: {
    transform: [{ rotate: '90deg' }]
  },
  entry: {
    paddingVertical: spacing.xs
  },
  expandedEntries: {
    paddingLeft: spacing.lg + spacing.xs
  },
  entryHeading: {
    minHeight: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  entryLabel: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: typography.metaSize
  },
  entryLabelIdle: {
    color: colors.textMuted
  },
  detail: {
    paddingLeft: spacing.lg,
    color: colors.textMuted,
    fontSize: typography.metaSize
  }
}))
