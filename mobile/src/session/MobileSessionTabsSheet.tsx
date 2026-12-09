import { Fragment, useMemo, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { BottomDrawer } from '../components/BottomDrawer'
import { AgentStateDot } from '../components/AgentStateDot'
import { useNow } from '../hooks/use-now'
import { formatTimeAgo } from '../worktree/agent-row-display'
import { colors, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  buildMobileSessionTabRow,
  type MobileSessionTabGroup,
  type MobileSessionTabRow,
  type MobileSessionTabSummary
} from './mobile-session-tab-rows'
import { MobileSessionTabMark } from './MobileSessionTabMark'
import type { MobileSessionController } from './use-mobile-session-controller'

const TILE_SIZE = 34
const TILE_DOT_RING = 2
const GROUP_ORDER: readonly MobileSessionTabGroup[] = ['needs-you', 'working', 'other']
const SECTION_TITLES: Record<MobileSessionTabGroup, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  other: 'Everything else'
}

/** Every tab in the workspace, what needs you first; tap one to go there, close one with its X. */
export function MobileSessionTabsSheet({
  controller,
  tabs,
  visible,
  onClose
}: {
  controller: MobileSessionController
  tabs: readonly MobileSessionTabSummary[]
  visible: boolean
  onClose: () => void
}) {
  useMobileColorScheme()
  // Why: the drawer draws its content only while shown, so a closed sheet runs no clock and builds no rows.
  return (
    <BottomDrawer visible={visible} onClose={onClose} dragContentToDismiss>
      <MobileSessionTabsSheetContent controller={controller} tabs={tabs} onClose={onClose} />
    </BottomDrawer>
  )
}

function MobileSessionTabsSheetContent({
  controller,
  tabs,
  onClose
}: {
  controller: MobileSessionController
  tabs: readonly MobileSessionTabSummary[]
  onClose: () => void
}) {
  useMobileColorScheme()
  const now = useNow(60_000)
  const { activeSessionTabId, worktreeName, switchSessionTab, handleCloseSessionTab } = controller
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
    return (
      <View key={row.tab.id}>
        {index > 0 ? <View style={styles.separator} /> : null}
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
              onClose()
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
      </View>
    )
  }

  return (
    <>
      <View style={styles.header}>
        <Text style={styles.sheetTitle} numberOfLines={1}>
          {title}
        </Text>
        {worktreeName ? (
          <Text style={styles.sheetSubtitle} numberOfLines={1}>
            {worktreeName}
          </Text>
        ) : null}
      </View>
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
    </>
  )
}

const styles = themedStyleSheet(() => ({
  header: { paddingHorizontal: spacing.xs, paddingBottom: spacing.sm },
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
  row: { minHeight: 60, flexDirection: 'row', alignItems: 'center' },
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
