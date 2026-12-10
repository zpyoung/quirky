import type { ReactNode } from 'react'
import { View, Text, Pressable } from 'react-native'
import { AlertTriangle, X } from 'lucide-react-native'
import { SessionDockColumn } from './SessionDockColumn'
import { dismissMobileSessionCreateWarningState } from './mobile-session-create-warning-state'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { styles } from './mobile-session-styles'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { MobileNativeChatDictationPreviewContext } from '../dictation/mobile-dictation-composer-context'
import { MobileSessionActiveContent } from './MobileSessionActiveContent'
import { MobileSessionCommandDock } from './MobileSessionCommandDock'
import { MobileSessionQuirkyAsk } from './MobileSessionQuirkyAsk'
import type { TerminalToolbarModifiers } from './use-terminal-toolbar-modifiers'

export function MobileSessionContentRow({
  controller,
  keysInRail,
  modifiers,
  rightSidebar
}: {
  controller: MobileSessionController
  keysInRail: boolean
  modifiers: TerminalToolbarModifiers
  rightSidebar?: ReactNode
}) {
  useMobileColorScheme()
  const {
    hostId,
    worktreeId,
    worktreeName,
    activePanel,
    setActivePanel,
    sessionContentRowWidth,
    canDockPanel,
    setCreateWarningState,
    createWarning,
    handleFileOpenStart,
    handleOpenedFileDiff,
    handleSessionContentRowLayout,
    dictationLive,
    chatDictationPreview
  } = controller
  return (
    <View style={styles.sessionContentRow} onLayout={handleSessionContentRowLayout}>
      <View style={styles.sessionContentMain}>
        {createWarning ? (
          <View style={styles.createWarningBanner}>
            <AlertTriangle size={16} color={colors.statusAmber} strokeWidth={2.2} />
            <Text style={styles.createWarningText}>{createWarning}</Text>
            <Pressable
              style={styles.createWarningDismiss}
              onPress={() => setCreateWarningState(dismissMobileSessionCreateWarningState)}
              accessibilityLabel="Dismiss workspace creation warning"
              hitSlop={8}
            >
              <X size={16} color={colors.textMuted} strokeWidth={2.2} />
            </Pressable>
          </View>
        ) : null}
        <MobileDictationLiveContext.Provider value={dictationLive}>
          <MobileNativeChatDictationPreviewContext.Provider value={chatDictationPreview}>
            <MobileSessionActiveContent controller={controller} />
            <MobileSessionQuirkyAsk controller={controller} />
            {/* Why: translate instead of resize so keyboard toggles don't trigger a server-side PTY viewport change. */}
            <MobileSessionCommandDock
              controller={controller}
              keysInRail={keysInRail}
              modifiers={modifiers}
            />
          </MobileNativeChatDictationPreviewContext.Provider>
        </MobileDictationLiveContext.Provider>
      </View>
      {rightSidebar}
      {canDockPanel && activePanel !== null && (
        <SessionDockColumn
          activePanel={activePanel}
          hostId={hostId}
          worktreeId={worktreeId}
          name={worktreeName || ''}
          availableWidth={sessionContentRowWidth}
          onRequestClose={() => setActivePanel(null)}
          onFileOpenStart={handleFileOpenStart}
          onOpenedFileDiff={handleOpenedFileDiff}
        />
      )}
    </View>
  )
}
