import { useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Plus } from 'lucide-react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming
} from 'react-native-reanimated'
import { triggerMediumImpact, triggerSelection } from '../platform/haptics'
import { AgentStateDot } from '../components/AgentStateDot'
import { useKeyboardPersistingTaps } from '../platform/keyboard-persisting-taps'
import { useReducedMotionEnabled } from '../platform/use-reduced-motion'
import { useNow } from '../hooks/use-now'
import { agentStateLabel } from '../worktree/agent-row-display'
import { colors, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  buildMobileSessionTabSummary,
  type MobileSessionTabSummary
} from './mobile-session-tab-rows'
import { MobileSessionHeaderIconButton } from './MobileSessionHeaderIconButton'
import { MobileSessionTabMark } from './MobileSessionTabMark'
import { MobileSessionTabsSheet } from './MobileSessionTabsSheet'
import { QuickCommandsTabButton } from './QuickCommandsTabButton'
import type { MobileSessionController } from './use-mobile-session-controller'

const SWIPE_SETTLE_MS = 250
// A tab arriving from the side starts this far out, as a share of the tab cell's width.
const SWIPE_ENTRY_SHARE = 0.4
const FLICK_VELOCITY = 600
// With no tab on that side, the tab gives only this share of the drag.
const EDGE_RESISTANCE = 0.25
const DRAG_CLICK_WINDOW_MS = 400

/** The tab you're in as one cell: tap for its actions, swipe for the next one; the count shows every tab, + adds one. */
export function MobileSessionTabBar({
  controller,
  inTopBar
}: {
  controller: MobileSessionController
  inTopBar: boolean
}) {
  useMobileColorScheme()
  const {
    activeSessionTabId,
    connState,
    createTabBusy,
    setCreateError,
    setShowCreateTabDrawer,
    setShowQuickCommands,
    quickCommandsSupported,
    showToast,
    switchSessionTab,
    openSessionTabActionSheetAfterKeyboardDismiss,
    visibleTabs
  } = controller
  // Why: the first tap must reach the bar with the keyboard open instead of only dismissing it (#5106).
  const keepsKeyboard = useKeyboardPersistingTaps('handled')
  const now = useNow(60_000)
  const rows = useMemo(
    () => visibleTabs.map((tab) => buildMobileSessionTabSummary(tab, now)),
    [visibleTabs, now]
  )
  const activeIndex = rows.findIndex((row) => row.tab.id === activeSessionTabId)
  const active: MobileSessionTabSummary | undefined = rows[activeIndex]
  const previous = activeIndex > 0 ? rows[activeIndex - 1] : undefined
  const next = activeIndex !== -1 ? rows[activeIndex + 1] : undefined
  const othersNeedYou = rows.some(
    (row) => row.tab.id !== activeSessionTabId && row.group === 'needs-you'
  )
  const [sheetOpen, setSheetOpen] = useState(false)

  const reducedMotion = useReducedMotionEnabled() === true
  const offset = useSharedValue(0)
  const width = useSharedValue(0)
  // On the web, releasing a mouse drag also clicks the tab.
  const dragEndedAtRef = useRef(0)
  const settle = (to: number) =>
    withTiming(
      to,
      reducedMotion
        ? { duration: 0, reduceMotion: ReduceMotion.Never }
        : { duration: SWIPE_SETTLE_MS, easing: Easing.bezier(0.2, 0.8, 0.2, 1) }
    )
  const step = (target: MobileSessionTabSummary | undefined, direction: 1 | -1) => {
    if (!target) {
      offset.value = settle(0)
      return
    }
    triggerSelection()
    switchSessionTab(target.tab)
    offset.value = withSequence(
      withTiming(-direction * width.value * SWIPE_ENTRY_SHARE, { duration: 0 }),
      settle(0)
    )
  }
  // Callbacks run on JS: the session page is a web document, and stepping switches React state.
  const pan = Gesture.Pan()
    .runOnJS(true)
    .enabled(rows.length > 1)
    .activeOffsetX([-12, 12])
    .failOffsetY([-10, 10])
    .onUpdate((event) => {
      const target = event.translationX > 0 ? previous : next
      offset.value = target ? event.translationX : event.translationX * EDGE_RESISTANCE
    })
    .onEnd((event, success) => {
      // oxlint-disable-next-line react/purity -- runs when the drag ends, never during render.
      dragEndedAtRef.current = Date.now()
      // An interrupted drag (touch cancelled, another gesture took over) never switches tabs.
      if (!success) {
        offset.value = settle(0)
        return
      }
      const direction = event.translationX > 0 ? 1 : -1
      const flicked =
        Math.abs(event.velocityX) > FLICK_VELOCITY && Math.sign(event.velocityX) === direction
      if (Math.abs(event.translationX) > width.value / 2 || flicked) {
        step(direction === 1 ? previous : next, direction)
        return
      }
      offset.value = settle(0)
    })
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const contentStyle = useAnimatedStyle(
    () => ({
      transform: [{ translateX: offset.value }],
      opacity: 1 - Math.min(Math.abs(offset.value) / Math.max(width.value, 1), 1) * 0.6
    }),
    [offset, width]
  )

  const status = active?.dotState && active.dotState !== 'idle' ? active.dotState : undefined
  const countLabel = rows.length === 1 ? '1 tab' : `${rows.length} tabs`
  const tabLabel = [active?.title, status ? agentStateLabel(status) : null]
    .filter(Boolean)
    .join(', ')
  const countAccessibilityLabel = [countLabel, othersNeedYou ? 'another tab needs you' : null]
    .filter(Boolean)
    .join(', ')
  const createDisabled = createTabBusy || connState !== 'connected'
  const openTabActions = () => {
    // The click a drag release produces on the web belongs to the drag.
    if (!active || Date.now() - dragEndedAtRef.current < DRAG_CLICK_WINDOW_MS) {
      return
    }
    openSessionTabActionSheetAfterKeyboardDismiss(active.tab)
  }

  return (
    <View ref={keepsKeyboard} style={inTopBar ? styles.barInTopBar : styles.bar}>
      {/* pan-y keeps vertical touches with the page on the web. */}
      <GestureDetector gesture={pan} touchAction="pan-y">
        <View
          style={styles.tabCell}
          onLayout={(event) => {
            width.value = event.nativeEvent.layout.width
          }}
        >
          <Pressable
            style={({ pressed }) => [styles.tabPress, pressed && styles.cellPressed]}
            onPress={openTabActions}
            onLongPress={() => {
              triggerMediumImpact()
              openTabActions()
            }}
            delayLongPress={400}
            disabled={!active}
            accessibilityRole="button"
            accessibilityLabel={tabLabel || countLabel}
            accessibilityHint="Shows actions for this tab"
            accessibilityActions={[
              ...(next ? [{ name: 'nextTab', label: 'Next tab' }] : []),
              ...(previous ? [{ name: 'previousTab', label: 'Previous tab' }] : [])
            ]}
            onAccessibilityAction={(event) => {
              const name = event.nativeEvent.actionName
              if (name === 'nextTab') {
                step(next, -1)
              } else if (name === 'previousTab') {
                step(previous, 1)
              }
            }}
          >
            {/* Only the contents slide, so the cell stays flush with the screen edge. */}
            <Animated.View style={[styles.tabContent, contentStyle]}>
              {active ? (
                <>
                  {status ? <AgentStateDot state={status} /> : null}
                  <View style={styles.mark}>
                    <MobileSessionTabMark row={active} size={14} />
                  </View>
                </>
              ) : null}
              <Text style={styles.title} numberOfLines={1}>
                {active?.title ?? countLabel}
              </Text>
            </Animated.View>
          </Pressable>
        </View>
      </GestureDetector>
      <Pressable
        style={({ pressed }) => [styles.countCell, pressed && styles.cellPressed]}
        onPress={() => setSheetOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={countAccessibilityLabel}
        accessibilityHint="Shows all tabs"
      >
        <View style={styles.countBox}>
          <Text style={styles.countText}>{rows.length}</Text>
        </View>
        {othersNeedYou ? <View style={styles.alert} /> : null}
      </Pressable>
      <MobileSessionHeaderIconButton
        disabled={createDisabled}
        onPress={() => {
          setCreateError('')
          setShowCreateTabDrawer(true)
        }}
        accessibilityLabel="New tab"
        icon={Plus}
      />
      {/* Why: stable placement matters, while old hosts must stay gated because they strip agentPrompt. */}
      <QuickCommandsTabButton
        disabled={createDisabled}
        onPress={() => {
          if (quickCommandsSupported === true) {
            setShowQuickCommands(true)
            return
          }
          showToast(
            quickCommandsSupported === false
              ? 'Desktop update required for quick commands'
              : 'Checking desktop capabilities — try again in a moment',
            1600
          )
        }}
      />
      <MobileSessionTabsSheet
        controller={controller}
        tabs={rows}
        visible={sheetOpen}
        onClose={() => setSheetOpen(false)}
      />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  bar: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  // Cancels the top bar's vertical padding so the cells run the bar's full height.
  barInTopBar: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    marginVertical: -spacing.xs,
    marginLeft: spacing.md,
    borderLeftWidth: 1,
    borderLeftColor: colors.borderSubtle
  },
  // The open tab, drawn like the old strip's active tab: raised, with a line under it.
  tabCell: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    backgroundColor: colors.bgRaised,
    borderBottomWidth: 2,
    borderBottomColor: colors.textSecondary,
    borderRightWidth: 1,
    borderRightColor: colors.borderSubtle,
    overflow: 'hidden'
  },
  tabPress: {
    flex: 1,
    justifyContent: 'center',
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm
  },
  tabContent: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  // Keeps web SVGs from shrinking before the title ellipsizes.
  mark: { flexShrink: 0 },
  title: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: '600',
    color: colors.textPrimary
  },
  countCell: {
    width: 44,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center'
  },
  cellPressed: { backgroundColor: colors.bgRaised },
  countBox: {
    minWidth: 19,
    height: 19,
    paddingHorizontal: 3,
    borderRadius: radii.row,
    borderWidth: 1.8,
    borderColor: colors.textPrimary,
    alignItems: 'center',
    justifyContent: 'center'
  },
  countText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textPrimary,
    fontVariant: ['tabular-nums']
  },
  // Another tab needs you: a red dot on the count's corner, ringed in the bar's colour.
  alert: {
    position: 'absolute',
    top: 8,
    right: 9,
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: colors.statusRed,
    borderWidth: 2,
    borderColor: colors.bgPanel
  }
}))
