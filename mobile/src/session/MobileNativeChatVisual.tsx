import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import { Maximize2, X } from 'lucide-react-native'
import type { NativeChatVisualDirective } from '../../../src/shared/native-chat-visual-directive'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT } from './mobile-native-chat-visual-host-document'
import { MobileNativeChatVisualFrame } from './MobileNativeChatVisualFrame'
import { useMobileNativeChatVisual } from './use-mobile-native-chat-visual'
import type { MobileNativeChatVisualRender } from './mobile-native-chat-visual-context'
import {
  FullSizeSheet,
  restoreAccessibilityFocus,
  useEscapeDismiss,
  useLiveFullscreenHost
} from '../components/MobileMarkdownFullSize'
import { useBackClaim } from '../navigation/use-back-claim'

const DEFAULT_TITLE = 'Visualization'

/** The quiet reserved space a visual takes while it loads. */
function MobileNativeChatVisualPlaceholder() {
  useMobileColorScheme()
  return (
    <View style={[styles.frame, styles.placeholder]}>
      <ActivityIndicator size="small" color={colors.textMuted} />
    </View>
  )
}

/** The transcript's visual renderer for a structured chat's source; null without one. */
export function useMobileNativeChatVisualRenderer(
  source: MobileNativeChatVisualSource | null
): MobileNativeChatVisualRender | null {
  return useMemo(
    () =>
      source
        ? (directive) => <MobileNativeChatVisual directive={directive} source={source} />
        : null,
    [source]
  )
}

/** A `::quirky-visual{...}` line in a finished assistant reply, rendered from the chat's host. */
export const MobileNativeChatVisual = memo(function MobileNativeChatVisual({
  directive,
  source
}: {
  directive: NativeChatVisualDirective
  source: MobileNativeChatVisualSource
}) {
  useMobileColorScheme()
  const { state, retry } = useMobileNativeChatVisual(source, directive.file)
  // A frame that navigated away or kept crashing; cleared by the reader's retry.
  const [frameFailed, setFrameFailed] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const trigger: { current: View | null } = useRef(null)
  const closeButton: { current: View | null } = useRef(null)
  const insets = useWindowSafeAreaInsets()
  const title = directive.title ?? DEFAULT_TITLE
  const onFrameFailed = useCallback(() => {
    setFrameFailed(true)
    setFullscreen(false)
  }, [])
  const onRetry = useCallback(() => {
    setFrameFailed(false)
    retry()
  }, [retry])
  const closeFullscreen = useCallback(() => {
    setFullscreen(false)
    restoreAccessibilityFocus(trigger.current)
  }, [])
  // No modal presents this frame, so back and Escape are claimed here while it is full screen.
  useBackClaim(
    fullscreen
      ? () => {
          closeFullscreen()
          return true
        }
      : null
  )
  useEscapeDismiss(fullscreen, closeFullscreen)
  // Web presents this mounted frame itself in a viewport-bounded dialog; on native there
  // is no frame to preserve, so expansion opens the modal sheet with the source instead.
  const liveWeb = Platform.OS === 'web'
  useLiveFullscreenHost(fullscreen && liveWeb, trigger, title, closeFullscreen)
  useEffect(() => {
    if (fullscreen) {
      restoreAccessibilityFocus(closeButton.current)
    }
  }, [fullscreen])
  const fullscreenStyle: ViewStyle | undefined =
    fullscreen && liveWeb
      ? {
          // Web only (native opens the modal sheet below): `absolute` is the valid RN
          // value; the host hook pins the DOM node to `fixed` inset 0, the viewport.
          position: 'absolute',
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          zIndex: 1000,
          paddingTop: insets.top,
          paddingRight: insets.right,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left
        }
      : undefined

  if (state.kind === 'loading') {
    return <MobileNativeChatVisualPlaceholder />
  }
  if (state.kind === 'unavailable' || frameFailed) {
    return (
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel="Visualization unavailable"
        accessibilityHint="Tries to load it again"
        style={styles.unavailable}
      >
        <Text style={styles.unavailableText}>Visualization unavailable</Text>
      </Pressable>
    )
  }
  // Native has no frame to preserve: the existing sheet draws the noninteractive source,
  // and the inline frame stays exactly as it was.
  const nativeSheet =
    fullscreen && !liveWeb ? (
      <Modal key="visual-sheet" visible animationType="slide" onRequestClose={closeFullscreen}>
        <FullSizeSheet title={title} copyText={undefined} onClose={closeFullscreen}>
          <Text selectable style={styles.sourceText}>
            {state.html}
          </Text>
        </FullSizeSheet>
      </Modal>
    ) : null
  return (
    <View style={[styles.frame, fullscreen && styles.fullscreenFrame, fullscreenStyle]}>
      {fullscreen && liveWeb ? (
        <View key="fullscreen-header" style={styles.sheetHeader}>
          <Text style={styles.sheetTitle} numberOfLines={1} accessibilityRole="header">
            {title}
          </Text>
          <Pressable
            ref={closeButton}
            onPress={closeFullscreen}
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={8}
            style={styles.closeButton}
          >
            <X size={18} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
        </View>
      ) : null}
      {nativeSheet}
      {/* The one frame, restyled in place: `mode` only resizes its container and its
          document memo excludes mode, so expanding reloads nothing and loses no scroll. */}
      <MobileNativeChatVisualFrame
        key="visual-frame"
        html={state.html}
        title={title}
        mode={fullscreen && liveWeb ? 'fullscreen' : 'inline'}
        onFailed={onFrameFailed}
      />
      <Pressable
        key="expand-trigger"
        onPress={() => setFullscreen(true)}
        accessibilityRole="button"
        ref={trigger}
        accessibilityLabel={`Open ${title} full screen`}
        accessibilityState={{ expanded: fullscreen }}
        aria-hidden={fullscreen || undefined}
        pointerEvents={fullscreen ? 'none' : 'auto'}
        hitSlop={8}
        style={[styles.openButton, fullscreen && styles.expandHidden]}
      >
        <Maximize2 size={14} color={colors.textSecondary} strokeWidth={2.2} />
      </Pressable>
    </View>
  )
})

const styles = themedStyleSheet(() => ({
  frame: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.row,
    marginBottom: spacing.sm,
    overflow: 'hidden'
  },
  placeholder: {
    height: MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unavailable: { marginBottom: spacing.sm, paddingVertical: spacing.xs },
  unavailableText: { color: colors.textMuted, fontSize: typography.metaSize },
  openButton: {
    position: 'absolute',
    top: spacing.xs,
    right: spacing.xs,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgPanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  fullscreenFrame: {
    backgroundColor: colors.bgBase,
    borderWidth: 0,
    borderRadius: 0,
    marginBottom: 0
  },
  expandHidden: { opacity: 0 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  sheetTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  sourceText: {
    color: colors.textPrimary,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize
  },
  closeButton: { padding: spacing.xs }
}))
