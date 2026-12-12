import { View, Text, Pressable } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, MoreHorizontal, PanelLeftOpen, PanelRight } from 'lucide-react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { MobileSessionHeaderIconButton } from './MobileSessionHeaderIconButton'
import { StatusDot } from '../components/StatusDot'
import { PromptCacheCountdown } from '../components/PromptCacheCountdown'
import { styles } from './mobile-session-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useHostSidebarReveal } from '../layout/host-sidebar-reveal'
import { getMobileSessionTabTitle } from './mobile-terminal-tab-agent'
import { activeTabCacheDeadline } from './mobile-session-cache-deadline'
import type { MobileSessionController } from './use-mobile-session-controller'

export function MobileSessionHeader({
  controller,
  backInRail,
  tabsOpen,
  setTabsOpen
}: {
  controller: MobileSessionController
  backInRail: boolean
  tabsOpen: boolean
  setTabsOpen: (open: boolean) => void
}) {
  useMobileColorScheme()
  const {
    hostId,
    connState,
    forceReconnectHost,
    worktreeName,
    activeSessionTabId,
    openSessionTabActionSheetAfterKeyboardDismiss,
    activePanel,
    setShowHeaderMoreActions,
    requestLeaveSession,
    visibleTabs,
    showConnectionRetry,
    terminalSummary,
    showHeaderMoreButton
  } = controller
  const revealSidebar = useHostSidebarReveal()
  const active = visibleTabs.find((tab) => tab.id === activeSessionTabId)
  const title = active ? getMobileSessionTabTitle(active) : 'Workspace'
  const cacheExpiresAt = activeTabCacheDeadline(active, connState)
  const openTabs = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX(-18)
    .failOffsetY([-12, 12])
    .onEnd(({ translationX, velocityX }, success) => {
      if (success && (translationX < -48 || velocityX < -500)) {
        setTabsOpen(true)
      }
    })
  return (
    <SafeAreaView style={styles.sessionChrome} edges={['top']}>
      <View style={styles.sessionTopBar}>
        {revealSidebar ? (
          <MobileSessionHeaderIconButton
            accessibilityLabel="Show sidebar"
            icon={PanelLeftOpen}
            onPress={revealSidebar}
          />
        ) : null}
        {backInRail ? null : (
          <MobileSessionHeaderIconButton
            accessibilityLabel="Back to worktrees"
            icon={ChevronLeft}
            onPress={requestLeaveSession}
          />
        )}

        <View style={styles.sessionTitleBlock}>
          <GestureDetector gesture={openTabs} touchAction="pan-y">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title}
              accessibilityHint={active ? 'Shows actions for this tab' : 'Shows workspace tabs'}
              onPress={() =>
                active ? openSessionTabActionSheetAfterKeyboardDismiss(active) : setTabsOpen(true)
              }
            >
              <Text style={styles.sessionTitle} numberOfLines={1}>
                {title}
              </Text>
            </Pressable>
          </GestureDetector>
          <Pressable
            style={styles.sessionMetaRow}
            disabled={!showConnectionRetry}
            onPress={() => {
              if (hostId && forceReconnectHost) {
                void forceReconnectHost(hostId)
              }
            }}
            accessibilityRole={showConnectionRetry ? 'button' : undefined}
            accessibilityLabel={showConnectionRetry ? 'Reconnect to desktop' : undefined}
          >
            <StatusDot state={connState} />
            <Text style={styles.sessionMetaText} numberOfLines={1}>
              {worktreeName || terminalSummary}
            </Text>
            {cacheExpiresAt !== undefined ? (
              <PromptCacheCountdown expiresAt={cacheExpiresAt} style={styles.sessionMetaText} />
            ) : null}
          </Pressable>
        </View>
        {showHeaderMoreButton ? (
          <MobileSessionHeaderIconButton
            active={activePanel === 'pr'}
            accessibilityLabel="More session actions"
            icon={MoreHorizontal}
            onPress={() => setShowHeaderMoreActions(true)}
          />
        ) : null}
        <MobileSessionHeaderIconButton
          active={tabsOpen}
          accessibilityLabel={`${tabsOpen ? 'Hide' : 'Show'} workspace tabs (${visibleTabs.length})`}
          icon={PanelRight}
          onPress={() => setTabsOpen(!tabsOpen)}
        />
      </View>
    </SafeAreaView>
  )
}
