import { Fragment, useMemo, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable'
import { Folder, GitBranch, ListChecks, Plus, X } from 'lucide-react-native'
import { QuickCommandsTabButton } from './QuickCommandsTabButton'
import { MobileSessionHeaderIconButton } from './MobileSessionHeaderIconButton'
import { AgentStateDot } from '../components/AgentStateDot'
import { useNow } from '../hooks/use-now'
import { formatTimeAgo } from '../worktree/agent-row-display'
import { colors, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useReducedMotionEnabled } from '../platform/use-reduced-motion'
import {
  buildMobileSessionTabSummary,
  buildMobileSessionTabRow,
  type MobileSessionTabGroup,
  type MobileSessionTabRow
} from './mobile-session-tab-rows'
import { MobileSessionTabMark } from './MobileSessionTabMark'
import { useMobileHostAgentsVersion, useMobileScreenAgentHostId } from './use-mobile-plugin-agent'
import type { MobileSessionController } from './use-mobile-session-controller'

const TILE_SIZE = 34
const TILE_DOT_RING = 2
const GROUP_ORDER: readonly MobileSessionTabGroup[] = ['needs-you', 'working', 'other']
const SECTION_TITLES: Record<MobileSessionTabGroup, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  other: 'Everything else'
}

export function MobileSessionTabsSidebar({
  controller,
  onClose,
  docked
}: {
  controller: MobileSessionController
  onClose: () => void
  docked: boolean
}) {
  useMobileColorScheme()
  const now = useNow(60_000)
  const reducedMotion = useReducedMotionEnabled()
  const allowSwipe = !docked && reducedMotion === false
  const {
    activeSessionTabId,
    worktreeName,
    switchSessionTab,
    handleCloseSessionTab,
    visibleTabs,
    activePanel,
    handlePanelTap,
    isFolderWorkspaceRoute,
    isFloatingWorkspaceRoute,
    showChecksAction,
    createTabBusy,
    connState,
    setCreateError,
    setShowCreateTabDrawer,
    setShowQuickCommands,
    quickCommandsSupported,
    showToast
  } = controller
  const agentHostId = useMobileScreenAgentHostId()
  const hostAgentsVersion = useMobileHostAgentsVersion()
  const tabs = useMemo(
    () => visibleTabs.map((tab) => buildMobileSessionTabSummary(tab, now, agentHostId)),
    [visibleTabs, now, agentHostId, hostAgentsVersion]
  )
  // Sections hold still while the sheet is shown (closing included), so a row never moves under a finger.
  const [frozenGroups] = useState<ReadonlyMap<string, MobileSessionTabGroup>>(
    () => new Map(tabs.map((tab) => [tab.tab.id, tab.group]))
  )
  const rows = useMemo(() => tabs.map((tab) => buildMobileSessionTabRow(tab)), [tabs])
  const sections = GROUP_ORDER.map((group) => ({
    group,
    rows: rows.filter((row) => (frozenGroups.get(row.tab.id) ?? row.group) === group)
  })).filter((section) => section.rows.length > 0)
  const title = rows.length === 1 ? '1 tab' : `${rows.length} tabs`

  const renderRow = (row: MobileSessionTabRow, index: number) => {
    const current = row.tab.id === activeSessionTabId
    const badge = row.dotState && row.dotState !== 'idle' ? row.dotState : undefined
    const time = current ? 'Open' : row.timeAt !== null ? formatTimeAgo(row.timeAt, now) : ''
    const content = (
      <View style={[styles.row, current && styles.rowCurrent]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[row.title, row.detail, time].filter(Boolean).join(', ')}
          accessibilityState={{ selected: current }}
          style={({ pressed }) => [styles.rowPress, pressed && styles.rowPressed]}
          onPress={() => {
            if (!current) {
              switchSessionTab(row.tab)
            }
            if (!docked) {
              onClose()
            }
          }}
        >
          <View style={styles.tile}>
            <MobileSessionTabMark row={row} size={17} />
            {badge ? (
              <View style={styles.tileBadge}>
                <AgentStateDot state={badge} />
              </View>
            ) : null}
          </View>
          <View style={styles.text}>
            <Text style={styles.title} numberOfLines={1}>
              {row.title}
            </Text>
            <Text style={styles.detail} numberOfLines={1}>
              {row.detail}
            </Text>
          </View>
          {time ? <Text style={[styles.time, current && styles.timeCurrent]}>{time}</Text> : null}
        </Pressable>
        <Pressable
          style={({ pressed }) => [styles.close, pressed && styles.rowPressed]}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={`Close ${row.title}`}
          onPress={() => void handleCloseSessionTab(row.tab)}
        >
          <X size={16} color={colors.textSecondary} strokeWidth={2.1} />
        </Pressable>
      </View>
    )
    return (
      <View key={row.tab.id}>
        {index > 0 ? <View style={styles.separator} /> : null}
        {allowSwipe ? (
          <ReanimatedSwipeable
            overshootRight={false}
            renderRightActions={(_progress, _translation, swipeable) => (
              <Pressable
                style={styles.swipeClose}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                onPress={() => {
                  swipeable.close()
                  void handleCloseSessionTab(row.tab)
                }}
              >
                <Text style={styles.swipeCloseText}>Close</Text>
              </Pressable>
            )}
          >
            {content}
          </ReanimatedSwipeable>
        ) : (
          content
        )}
      </View>
    )
  }

  const canCreate = !createTabBusy && connState === 'connected'
  const places = [
    ...(!isFloatingWorkspaceRoute ? [{ id: 'files', label: 'Files', Icon: Folder } as const] : []),
    ...(!isFolderWorkspaceRoute && !isFloatingWorkspaceRoute
      ? [{ id: 'sourceControl', label: 'Source control', Icon: GitBranch } as const]
      : []),
    ...(showChecksAction ? [{ id: 'pr', label: 'Checks', Icon: ListChecks } as const] : [])
  ]
  const content = (
    <View style={styles.inner}>
      <View style={styles.header}>
        <Text style={styles.sheetTitle} numberOfLines={1}>
          {title}
        </Text>
        {worktreeName ? (
          <Text style={styles.sheetSubtitle} numberOfLines={1}>
            {worktreeName}
          </Text>
        ) : null}
        <MobileSessionHeaderIconButton
          accessibilityLabel="Hide workspace tabs"
          icon={X}
          onPress={onClose}
        />
      </View>
      {places.length > 0 ? (
        <View style={styles.places}>
          {places.map(({ id, label, Icon }) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityState={{ selected: activePanel === id }}
              style={({ pressed }) => [styles.place, pressed && styles.rowPressed]}
              onPress={() => {
                onClose()
                handlePanelTap(id)
              }}
            >
              <Icon size={16} color={colors.textSecondary} />
              <Text style={styles.title}>{label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={styles.body}>
        {sections.map((section) => (
          <Fragment key={section.group}>
            {sections.length > 1 ? (
              <Text style={styles.sectionTitle}>{SECTION_TITLES[section.group]}</Text>
            ) : null}
            <View style={styles.group}>{section.rows.map(renderRow)}</View>
          </Fragment>
        ))}
      </View>
      <View style={styles.newActions}>
        <MobileSessionHeaderIconButton
          accessibilityLabel="New tab"
          icon={Plus}
          disabled={!canCreate}
          onPress={() => {
            onClose()
            setCreateError('')
            setShowCreateTabDrawer(true)
          }}
        />
        <QuickCommandsTabButton
          disabled={!canCreate}
          onPress={() => {
            if (quickCommandsSupported === true) {
              onClose()
              setShowQuickCommands(true)
            } else {
              showToast(
                quickCommandsSupported === false
                  ? 'Desktop update required for quick commands'
                  : 'Checking desktop capabilities',
                1600
              )
            }
          }}
        />
      </View>
    </View>
  )
  return docked ? (
    <ScrollView style={styles.docked} keyboardShouldPersistTaps="handled">
      {content}
    </ScrollView>
  ) : (
    content
  )
}

const styles = themedStyleSheet(() => ({
  inner: { padding: spacing.md },
  docked: {
    width: 280,
    flexGrow: 0,
    backgroundColor: colors.bgBase,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    paddingBottom: spacing.sm
  },
  places: { gap: spacing.xs, marginBottom: spacing.sm },
  place: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.button
  },
  newActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' },
  sheetTitle: { fontSize: 15, fontWeight: '600', color: colors.textPrimary },
  sheetSubtitle: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  body: { paddingBottom: spacing.lg, gap: spacing.sm },
  sectionTitle: {
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.xs,
    fontSize: 12,
    fontWeight: '500',
    color: colors.textMuted
  },
  group: { backgroundColor: colors.bgPanel, borderRadius: 12, overflow: 'hidden' },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: spacing.lg + TILE_SIZE + spacing.md
  },
  row: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.bgPanel
  },
  rowCurrent: { backgroundColor: colors.bgRaised },
  rowPress: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: spacing.lg,
    paddingVertical: spacing.sm
  },
  rowPressed: { backgroundColor: colors.bgRaised },
  close: {
    width: 44,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center'
  },
  swipeClose: {
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.bgRaised,
    alignItems: 'center',
    justifyContent: 'center'
  },
  swipeCloseText: { fontSize: 13, fontWeight: '600', color: colors.statusRed },
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: radii.card,
    backgroundColor: colors.bgRaised,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // The state dot on the tile's corner, ringed in the group's colour.
  tileBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    padding: TILE_DOT_RING,
    borderRadius: 10,
    backgroundColor: colors.bgPanel
  },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 15, fontWeight: '600', color: colors.textPrimary },
  detail: { fontSize: 13, color: colors.textSecondary },
  time: { fontSize: 12, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  timeCurrent: { fontWeight: '600', color: colors.accent }
}))
