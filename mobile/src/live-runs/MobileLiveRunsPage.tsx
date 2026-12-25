import { useEffect, useMemo, useState } from 'react'
import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { ChevronLeft, ChevronRight } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  readRecentRuns,
  readRunDelivery,
  recentRunsTarget,
  runDeliveryTarget,
  type RecentRun
} from '../../../src/shared/plugins/live-run-view'
import {
  describeFollowing,
  describeRecentRun,
  describeRevision,
  describeRunDelivery,
  runHeadline,
  type LiveRunRow
} from '../../../src/shared/plugins/live-run-wording'
import type { PairedResourceState } from '../../../src/shared/plugins/paired-resource-follower'
import { MobileDictationStatusAnnouncement } from '../dictation/MobileDictationStatusAnnouncement'
import { useMobileDictationSpeech } from '../dictation/use-mobile-dictation-announcements'
import { useAppActive, useNow } from '../hooks/use-now'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { usePairedLiveResource } from './use-paired-live-resource'

const FRESHNESS_CHECK_MS = 15_000

/** The runs of one workspace's project, followed live and read-only. */
export function MobileLiveRunsPage({
  client,
  connState,
  workspace,
  onClose,
  onOpenNeedsYou
}: {
  client: RpcClient | null
  connState: ConnectionState
  /** The worktree or folder workspace on `client`'s host. */
  workspace: string
  onClose: () => void
  onOpenNeedsYou: () => void
}) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const [openRun, setOpenRun] = useState<string | null>(null)
  const active = useAppActive() && connState === 'connected'
  const now = useNow(FRESHNESS_CHECK_MS, active)
  const target = useMemo(() => recentRunsTarget(workspace), [workspace])
  const state = usePairedLiveResource(client, target, active)
  const { notice, canShow } = describeFollowing(state, now, t)
  const view = state && 'view' in state ? state.view : null
  const runs = canShow && view ? readRecentRuns(view) : null
  const run = runs?.find(({ runId }) => runId === openRun)
  const back = openRun ? () => setOpenRun(null) : onClose

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={back}>
      <SafeAreaView style={styles.page}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.back', 'Back')}
            onPress={back}
            style={styles.back}
          >
            <ChevronLeft size={22} color={colors.textSecondary} />
          </Pressable>
          <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
            {run?.pipelineName || t('components.pluginTab.liveRun.title', 'Pipeline runs')}
          </Text>
        </View>
        <ScrollView contentContainerStyle={styles.content}>
          {openRun ? (
            <RunDetails
              key={openRun}
              client={client}
              workspace={workspace}
              runId={openRun}
              summary={run}
              active={active}
              now={now}
              onOpenNeedsYou={onOpenNeedsYou}
            />
          ) : (
            <>
              <Notice text={notice} />
              <Spoken headline={null} notice={canShow ? null : notice} />
              {runs?.map((recent) => (
                <Pressable
                  key={recent.runId}
                  accessibilityRole="button"
                  onPress={() => setOpenRun(recent.runId)}
                  style={({ pressed }) => [styles.run, pressed && styles.pressed]}
                >
                  <View style={styles.runText}>
                    <Text style={styles.runName}>{recent.pipelineName || recent.runId}</Text>
                    <Text style={styles.secondary}>{describeRecentRun(recent, t)}</Text>
                  </View>
                  <ChevronRight size={18} color={colors.textMuted} />
                </Pressable>
              ))}
              {runs?.length === 0 ? (
                <Text style={styles.secondary}>
                  {t('components.pluginTab.liveRun.empty', 'No runs in this project yet.')}
                </Text>
              ) : null}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  )
}

function RunDetails({
  client,
  workspace,
  runId,
  summary,
  active,
  now,
  onOpenNeedsYou
}: {
  client: RpcClient | null
  workspace: string
  runId: string
  /** What the list still says about this run, for a host that can't send its details. */
  summary: RecentRun | undefined
  active: boolean
  now: number
  onOpenNeedsYou: () => void
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const target = useMemo(() => runDeliveryTarget(workspace, runId), [workspace, runId])
  const state = usePairedLiveResource(client, target, active)
  const { notice, canShow } = describeFollowing(state, now, t)
  const shown = canShow ? shownRun(state) : null
  const pending = shown ? shown.run.pendingDecision : summary?.pendingDecision
  return (
    <>
      <Notice text={notice} />
      <Spoken headline={shown && runHeadline(shown.run, t)} notice={notice} />
      {shown ? (
        <>
          <Rows rows={describeRunDelivery(shown.run, t)} />
          <Text style={styles.secondary}>
            {describeRevision(shown.run, new Date(shown.readAt).toLocaleTimeString(locale), t)}
          </Text>
        </>
      ) : summary ? (
        <Text style={styles.runName}>{describeRecentRun(summary, t)}</Text>
      ) : null}
      {pending ? (
        <NeedsYouButton
          label={t('components.pluginTab.liveRun.openNeedsYou', 'Open Needs you')}
          onPress={onOpenNeedsYou}
        />
      ) : null}
    </>
  )
}

function shownRun(state: PairedResourceState | null) {
  if (!state || !('view' in state) || !state.view) {
    return null
  }
  const run = readRunDelivery(state.view)
  return run && { run, readAt: state.view.freshness.observedAt - state.clockOffset }
}

function Rows({ rows }: { rows: readonly LiveRunRow[] }) {
  return (
    <View style={styles.rows}>
      {rows.map(({ label, lines, tone }) => (
        <View
          key={label}
          accessible
          accessibilityLabel={[label, ...lines.map(({ text }) => text)].join(', ')}
        >
          <Text style={styles.rowLabel}>{label}</Text>
          {lines.map(({ text }, index) => (
            <Text key={index} style={[styles.rowLine, index === 0 && tone && styles[tone]]}>
              {text}
            </Text>
          ))}
        </View>
      ))}
    </View>
  )
}

const Notice = ({ text }: { text: string | null }) =>
  text ? <Text style={styles.notice}>{text}</Text> : null

/** Says each new headline and notice once. Rows that only count up stay quiet. */
function Spoken({ headline, notice }: { headline: string | null; notice: string | null }) {
  const { say, liveText } = useMobileDictationSpeech()
  useEffect(() => {
    if (headline) {
      say(headline)
    }
  }, [headline, say])
  useEffect(() => {
    if (notice) {
      say(notice)
    }
  }, [notice, say])
  return <MobileDictationStatusAnnouncement liveText={liveText} />
}

const styles = themedStyleSheet(() => ({
  page: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: {
    flex: 1,
    fontSize: typography.bodySize,
    color: colors.textPrimary,
    fontWeight: '600'
  },
  content: { padding: spacing.lg, gap: spacing.md },
  notice: { fontSize: typography.bodySize, color: colors.textSecondary },
  run: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel
  },
  pressed: { opacity: 0.7 },
  runText: { flex: 1, gap: spacing.xs },
  runName: { fontSize: typography.bodySize, color: colors.textPrimary },
  secondary: { fontSize: typography.metaSize, color: colors.textSecondary },
  rows: {
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel
  },
  rowLabel: { fontSize: typography.metaSize, color: colors.textSecondary },
  rowLine: { fontSize: typography.bodySize, color: colors.textPrimary },
  neutral: {},
  good: { color: colors.statusGreen },
  warn: { color: colors.statusAmber },
  bad: { color: colors.statusRed }
}))
