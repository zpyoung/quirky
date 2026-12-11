import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  avatarDayRecap,
  avatarLogText,
  avatarLogTexts,
  isAvatarActionEntry,
  localDayStart,
  reopenedAvatarItemIds,
  type AvatarDayRecap
} from '../../../src/shared/avatar/avatar-timeline'
import type { AvatarLogEntry, AvatarRule } from '../../../src/shared/avatar/avatar-types'
import type { MobileNativeChatTranscriptDecorator } from '../session/MobileNativeChatView'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import { readAvatarLog } from './avatar-claim-reads'
import { AVATAR_REFRESH_MS, readAvatarRules, reopenAvatarItem } from './use-avatar'

const EMPTY_LOG: readonly AvatarLogEntry[] = []
const EMPTY_RULES: readonly AvatarRule[] = []
const recapList = new Intl.ListFormat()

type TimelineState = {
  client: RpcClient
  entries: readonly AvatarLogEntry[] | null
  rules: readonly AvatarRule[]
}

type TimedRow = { at: number; row: ReactElement }

function recapPart(count: number, singular: string, plural: string): string[] {
  return count ? [`${count} ${count === 1 ? singular : plural}`] : []
}

function DayDivider({ day, recap }: { day: number; recap: AvatarDayRecap | null }) {
  useMobileColorScheme()
  const parts = recap
    ? [
        ...recapPart(recap.actions, 'action', 'actions'),
        ...recapPart(recap.passed, 'item passed to you', 'items passed to you'),
        ...recapPart(recap.settled, 'item settled for you', 'items settled for you'),
        ...recapPart(recap.refused, 'action refused by Quirky', 'actions refused by Quirky'),
        ...recapPart(recap.youActed, 'change by you', 'changes by you')
      ]
    : null
  return (
    <View style={styles.day} testID="avatar-day">
      <Text style={styles.title}>
        {new Date(day).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
      </Text>
      {parts === null ? null : (
        <Text style={styles.muted}>
          {parts.length ? `The log records ${recapList.format(parts)}.` : 'Nothing new in the log'}
        </Text>
      )}
    </View>
  )
}

function SettledRow({
  entry,
  rule,
  reopened,
  client,
  onReopened
}: {
  entry: AvatarLogEntry
  rule: AvatarRule | undefined
  reopened: boolean
  client: RpcClient | null
  onReopened: () => void
}) {
  useMobileColorScheme()
  const itemId = avatarLogText(entry, 'itemId')
  const title = avatarLogText(entry, 'title')
  const actions = avatarLogTexts(entry, 'actions')
  const [write, setWrite] = useState<'idle' | 'pending' | 'done' | 'failed'>('idle')
  return (
    <View style={styles.row} testID="avatar-settled">
      <Text style={styles.title}>{title ? `Settled for you · ${title}` : 'Settled for you'}</Text>
      {rule ? <Text style={styles.muted}>{`Under “${rule.text}”`}</Text> : null}
      {actions.length ? <Text style={styles.muted}>{recapList.format(actions)}</Text> : null}
      {reopened || write === 'done' ? (
        <Text style={styles.muted}>Reopened</Text>
      ) : itemId === null ? null : (
        <Pressable
          accessibilityRole="button"
          disabled={write === 'pending' || client === null}
          style={styles.button}
          onPress={async () => {
            if (client === null) {
              return
            }
            setWrite('pending')
            const result = await reopenAvatarItem(client, itemId)
            setWrite(result.kind === 'done' ? 'done' : 'failed')
            if (result.kind === 'done') {
              onReopened()
            }
          }}
        >
          <Text style={styles.link}>Reopen</Text>
        </Pressable>
      )}
      {write === 'failed' && !reopened ? (
        <Text style={styles.error}>Could not reopen this item.</Text>
      ) : null}
    </View>
  )
}

export function useAvatarTimeline({
  client,
  connected,
  onOpenRules,
  onReopened
}: {
  client: RpcClient | null
  connected: boolean
  onOpenRules: () => void
  onReopened: () => void
}): MobileNativeChatTranscriptDecorator {
  useMobileColorScheme()
  const [state, setState] = useState<TimelineState | null>(null)
  useEffect(() => {
    if (!client || !connected) {
      return
    }
    let live = true
    let inFlight = false
    async function poll(peer: RpcClient): Promise<void> {
      if (inFlight) {
        return
      }
      inFlight = true
      const [entries, rules] = await Promise.all([readAvatarLog(peer), readAvatarRules(peer)])
      inFlight = false
      if (live && (entries !== null || rules.kind === 'answered')) {
        setState((previous) => ({
          client: peer,
          entries: entries ?? (previous?.client === peer ? previous.entries : null),
          rules:
            rules.kind === 'answered'
              ? rules.rules
              : previous?.client === peer
                ? previous.rules
                : EMPTY_RULES
        }))
      }
    }
    void poll(client)
    const timer = setInterval(() => void poll(client), AVATAR_REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [client, connected])
  const snapshot = state?.client === client ? state : null
  return useMemo<MobileNativeChatTranscriptDecorator>(() => {
    const entries = snapshot?.entries ?? EMPTY_LOG
    const rules = snapshot?.rules ?? EMPTY_RULES
    const rulesById = new Map(rules.map((rule) => [rule.id, rule]))
    const reopenedIds = reopenedAvatarItemIds(entries)
    const timed: TimedRow[] = []
    for (const entry of entries) {
      if (isAvatarActionEntry(entry)) {
        const verb = avatarLogText(entry, 'verb')
        const failed = avatarLogText(entry, 'failed') !== null
        const title =
          verb === null ? 'Avatar action' : `${failed ? 'Could not run' : 'Ran'} ${verb}`
        timed.push({
          at: entry.at,
          row: (
            <View key={entry.id} style={styles.row} testID="avatar-action">
              <Text style={styles.title}>{title}</Text>
              {entry.target ? (
                <Text style={styles.muted}>{`${entry.target.kind} ${entry.target.id}`}</Text>
              ) : null}
            </View>
          )
        })
      } else if (entry.kind === 'settled-for-you') {
        const itemId = avatarLogText(entry, 'itemId')
        timed.push({
          at: entry.at,
          row: (
            <SettledRow
              key={entry.id}
              entry={entry}
              rule={rulesById.get(avatarLogText(entry, 'ruleId') ?? '')}
              reopened={itemId !== null && reopenedIds.has(itemId)}
              client={connected ? client : null}
              onReopened={onReopened}
            />
          )
        })
      }
    }
    for (const rule of rules) {
      if (rule.state !== 'active' && rule.state !== 'proposed') {
        continue
      }
      timed.push({
        at: rule.confirmedAt ?? rule.createdAt,
        row: (
          <View key={rule.id} style={styles.row} testID="avatar-timeline-rule">
            <Text style={styles.title}>
              {rule.state === 'proposed' ? 'Suggested rule' : 'Confirmed rule'}
            </Text>
            <Text style={styles.muted}>{rule.text}</Text>
            {rule.state === 'proposed' ? (
              <Pressable accessibilityRole="button" style={styles.button} onPress={onOpenRules}>
                <Text style={styles.link}>Review rules</Text>
              </Pressable>
            ) : null}
          </View>
        )
      })
    }
    timed.sort((left, right) => left.at - right.at)
    return (rows) => {
      const before = new Map<string, ReactElement>()
      let previous: number | null = null
      let next = 0
      for (const row of rows) {
        if (row.timestamp === null) {
          continue
        }
        const at = row.timestamp
        const day = localDayStart(at)
        const blocks: ReactElement[] = []
        if (previous === null || localDayStart(previous) !== day) {
          blocks.push(
            <DayDivider
              key={day}
              day={day}
              recap={snapshot?.entries == null ? null : avatarDayRecap(entries, previous, at)}
            />
          )
        }
        while (next < timed.length && timed[next]!.at <= at) {
          blocks.push(timed[next++]!.row)
        }
        if (blocks.length > 0) {
          before.set(row.id, <>{blocks}</>)
        }
        previous = at
      }
      return {
        before,
        tail: next < timed.length ? <>{timed.slice(next).map(({ row }) => row)}</> : null
      }
    }
  }, [snapshot, client, connected, onOpenRules, onReopened])
}

const styles = themedStyleSheet(() => ({
  day: { alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.sm },
  row: {
    borderTopWidth: 1,
    borderColor: colors.borderSubtle,
    gap: spacing.xs,
    paddingVertical: spacing.sm
  },
  title: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '600' },
  muted: { color: colors.textSecondary, fontSize: typography.metaSize },
  error: { color: colors.statusRed, fontSize: typography.metaSize },
  button: { alignSelf: 'flex-start', paddingVertical: spacing.sm },
  link: { color: colors.accent, fontSize: typography.metaSize, fontWeight: '600' }
}))
