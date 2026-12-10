import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  changedSummaryParts,
  summaryStamp
} from '../../../src/shared/fork-workstreams/liaison-summary-stamp'
import type {
  LiaisonSummaryPart,
  LiaisonSummaryStamp
} from '../../../src/shared/fork-workstreams/liaison-summary-types'
import { useNow } from '../hooks/use-now'
import { triggerError, triggerSelection } from '../platform/haptics'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import { formatTimeAgo } from '../worktree/agent-row-display'
import { markWorkstreamSummarySeen, type WorkstreamEntry } from './use-workstreams'

const PART_LABELS: readonly { part: LiaisonSummaryPart; label: string }[] = [
  { part: 'whereThingsStand', label: 'Where things stand' },
  { part: 'next', label: 'Next' },
  { part: 'risks', label: 'Risks' }
]

const EMPTY_LINE = "The liaison writes a summary after the orchestrator's first report"

function agoText(writtenAt: string, now: number): string {
  const age = formatTimeAgo(Date.parse(writtenAt), now)
  return age === 'just now' ? age : `${age} ago`
}

function stampLine(
  stamp: Exclude<LiaisonSummaryStamp, { kind: 'none' }>,
  now: number
): { text: string; tone: 'muted' | 'amber' | 'red' } {
  switch (stamp.kind) {
    case 'fresh':
      return { text: `liaison · updated ${agoText(stamp.writtenAt, now)}`, tone: 'muted' }
    case 'behind':
      return { text: 'behind a newer orchestrator report', tone: 'amber' }
    case 'stale':
      return {
        text: `liaison isn't running · last updated ${agoText(stamp.writtenAt, now)}`,
        tone: 'red'
      }
  }
}

/**
 * The liaison's three-part summary with its age stamp, the parts changed since you last marked it
 * seen, and Mark seen. Nothing on a host that predates the summary or while the liaison is off.
 */
export function LiaisonSummaryCard({
  client,
  entry
}: {
  client: RpcClient | null
  entry: WorkstreamEntry
}) {
  useMobileColorScheme()
  const [markedVersion, setMarkedVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const now = useNow()
  if (!entry.liaisonSummaryCapable || !entry.liaisonEnabled) {
    return null
  }
  const versions = entry.liaisonSummaries
  const latest = versions.at(-1) ?? null
  if (latest === null) {
    return (
      <View style={styles.card} accessibilityLabel="Liaison summary">
        <Text style={styles.empty}>{EMPTY_LINE}</Text>
      </View>
    )
  }
  const stamp = summaryStamp({
    latest,
    lastOrchestratorReportAt: entry.lastOrchestratorReportAt,
    liaisonRunning: entry.liaison !== null && entry.liaison.state !== 'stopped'
  })
  const line = stamp.kind === 'none' ? null : stampLine(stamp, now)
  const changed = changedSummaryParts(
    versions,
    Math.max(entry.liaisonSummarySeenVersion, markedVersion)
  )

  const markSeen = async (): Promise<void> => {
    if (client === null || busy) {
      return
    }
    setBusy(true)
    setError(null)
    const result = await markWorkstreamSummarySeen(client, {
      id: entry.summary.id,
      version: latest.version
    })
    setBusy(false)
    if (result.kind === 'answered') {
      triggerSelection()
      setMarkedVersion(latest.version)
      return
    }
    triggerError()
    setError(
      result.kind === 'unavailable'
        ? 'This desktop cannot take this from the phone.'
        : 'Could not mark it seen. Try again.'
    )
  }

  return (
    <View style={styles.card} accessibilityLabel="Liaison summary">
      {line !== null ? (
        <Text
          style={[
            styles.stamp,
            line.tone === 'amber' && styles.stampAmber,
            line.tone === 'red' && styles.stampRed
          ]}
        >
          {line.text}
        </Text>
      ) : null}
      {PART_LABELS.map(({ part, label }) => {
        const text = latest[part]
        const isChanged = changed.includes(part)
        if (part === 'risks' && text === '' && !isChanged) {
          return null
        }
        return (
          <View key={part} style={[styles.part, isChanged && styles.partChanged]}>
            <Text style={styles.partLabel}>{isChanged ? `${label} · changed` : label}</Text>
            <Text style={text === '' ? styles.partEmpty : styles.partText}>
              {text === '' ? 'None' : text}
            </Text>
          </View>
        )
      })}
      <View style={styles.footer}>
        {changed.length > 0 ? (
          <>
            <Text style={styles.changedCount}>
              {`${changed.length} ${changed.length === 1 ? 'change' : 'changes'} since you looked`}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Mark seen"
              disabled={busy || client === null}
              style={[styles.markSeen, busy && styles.markSeenBusy]}
              onPress={() => void markSeen()}
            >
              <Text style={styles.markSeenLabel}>Mark seen</Text>
            </Pressable>
          </>
        ) : (
          <Text style={styles.upToDate}>Up to date</Text>
        )}
      </View>
      {error !== null ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  card: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  stamp: { fontSize: typography.metaSize, color: colors.textMuted },
  stampAmber: { color: colors.statusAmber },
  stampRed: { color: colors.statusRed },
  empty: { fontSize: typography.bodySize, color: colors.textSecondary },
  part: { gap: 2, paddingLeft: spacing.sm, borderLeftWidth: 2, borderLeftColor: 'transparent' },
  partChanged: { borderLeftColor: colors.accent },
  partLabel: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5
  },
  partText: { fontSize: typography.bodySize, color: colors.textPrimary },
  partEmpty: { fontSize: typography.bodySize, color: colors.textMuted },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  changedCount: { flex: 1, fontSize: typography.metaSize, color: colors.accent },
  upToDate: { fontSize: typography.metaSize, color: colors.textMuted },
  markSeen: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  markSeenBusy: { opacity: 0.5 },
  markSeenLabel: { fontSize: typography.metaSize, color: colors.textPrimary },
  error: { fontSize: typography.metaSize, color: colors.statusRed }
}))
