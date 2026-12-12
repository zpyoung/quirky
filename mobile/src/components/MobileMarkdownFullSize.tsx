import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  AccessibilityInfo,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  findNodeHandle,
  type ViewStyle
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useBackClaim } from '../navigation/use-back-claim'
import { MobileSourceCopyButton } from './MobileSourceCopyButton'

/** Hands focus back to a control the reader left, once the screen it opened has handed the screen back. */
export function restoreAccessibilityFocus(target: View | null): void {
  setTimeout(() => {
    const node: unknown = target
    if (Platform.OS === 'web') {
      if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
        node.focus()
      }
      return
    }
    const tag = target ? findNodeHandle(target) : null
    if (tag !== null) {
      AccessibilityInfo.setAccessibilityFocus(tag)
    }
  }, 0)
}

/** Escape dismisses an open block on web, where no native modal hands the key back. */
export function useEscapeDismiss(active: boolean, onDismiss: () => void): void {
  useEffect(() => {
    if (!active || Platform.OS !== 'web' || globalThis.window === undefined) {
      return
    }
    const listener = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onDismiss()
      }
    }
    globalThis.window.addEventListener('keydown', listener)
    return () => globalThis.window.removeEventListener('keydown', listener)
  }, [active, onDismiss])
}

/**
 * Web only: while `active`, the host is presented viewport-bounded, in tiers that never
 * reload a framed document — reparented to the document body with moveBefore where it
 * exists (state-preserving; a plain appendChild detaches an iframe and reloads it),
 * else the Fullscreen API top layer (no reparenting at all; `onExitFullscreen` syncs the
 * browser-owned exit), else left in place under its fixed inset. Nothing remounts, so a
 * diagram or frame inside keeps its document, scroll and state, and a moved host returns
 * to its original slot on deactivate. Focus is contained: Tab cycles inside the host
 * and focus landing outside is redirected back in.
 */
export function useLiveFullscreenHost(
  active: boolean,
  anchor: { current: View | null },
  label?: string,
  onExitFullscreen?: () => void
): void {
  // The element to move is the anchor's parent element: the frame the caller restyles
  // when presenting, whose child the anchor trigger is.
  useLayoutEffect(() => {
    if (!active || Platform.OS !== 'web' || typeof document === 'undefined' || !document.body) {
      return
    }
    // SAFETY: react-native-web renders the anchor Pressable as a div whose parent is the
    // frame View's div; this hook runs only there.
    const anchorNode = anchor.current as unknown as HTMLElement | null
    const node = anchorNode?.parentElement ?? null
    const parent = node?.parentNode
    if (!node || !parent) {
      return
    }
    const next = node.nextSibling
    // A plain appendChild reparent detaches an iframe and reloads its document, so moving
    // this host to the body uses moveBefore where offered (state-preserving); failing
    // that, the fullscreen tier below avoids reparenting altogether.
    const moveBefore = (target: Node, sibling: Node | null): boolean => {
      // SAFETY: feature-detected at runtime; older lib.dom types may not declare moveBefore.
      const host = target as Node & { moveBefore?: (child: Node, sibling?: Node | null) => void }
      if (typeof host.moveBefore !== 'function') {
        return false
      }
      try {
        host.moveBefore(node, sibling)
        return true
      } catch {
        return false
      }
    }
    const movedToBody = moveBefore(document.body, null)
    let restoreHost: () => void = () => undefined
    if (movedToBody) {
      restoreHost = () => {
        if (!moveBefore(parent, next?.parentNode === parent ? next : null)) {
          parent.appendChild(node)
        }
      }
    }
    if (!movedToBody && typeof node.requestFullscreen === 'function') {
      // Top layer without reparenting: the framed document survives untouched and the
      // browser owns Escape; a refusal (no transient activation) leaves the CSS host.
      void node.requestFullscreen().catch(() => undefined)
      const onFullscreenChange = () => {
        if (document.fullscreenElement !== node) {
          onExitFullscreen?.()
        }
      }
      document.addEventListener('fullscreenchange', onFullscreenChange)
      restoreHost = () => {
        document.removeEventListener('fullscreenchange', onFullscreenChange)
        if (document.fullscreenElement === node) {
          void document.exitFullscreen().catch(() => undefined)
        }
      }
    }
    // RN `ViewStyle` has no `fixed`; on web this DOM node is pinned to the viewport instead.
    const previousPosition = node.style.position
    node.style.position = 'fixed'
    node.setAttribute('role', 'dialog')
    node.setAttribute('aria-modal', 'true')
    if (label) {
      node.setAttribute('aria-label', label)
    }
    const focusables = () =>
      Array.from(node.querySelectorAll('button, iframe, [tabindex]')).filter(
        (element): element is HTMLElement =>
          element instanceof HTMLElement &&
          !element.hasAttribute('disabled') &&
          element.getAttribute('aria-hidden') !== 'true' &&
          element.tabIndex >= 0
      )
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') {
        return
      }
      const targets = focusables()
      if (targets.length === 0) {
        event.preventDefault()
        return
      }
      const first = targets[0]
      const last = targets[targets.length - 1]
      const current = document.activeElement
      if (first && last && event.shiftKey && (current === first || !node.contains(current))) {
        event.preventDefault()
        last.focus()
      } else if (
        first &&
        last &&
        !event.shiftKey &&
        (current === last || !node.contains(current))
      ) {
        event.preventDefault()
        first.focus()
      }
    }
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && !node.contains(event.target)) {
        focusables()[0]?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
      node.removeAttribute('role')
      node.removeAttribute('aria-modal')
      node.removeAttribute('aria-label')
      node.style.position = previousPosition
      restoreHost()
    }
  }, [active, anchor, label, onExitFullscreen])
}

/**
 * Desktop's `ChatFullSizeButton` on the phone: a wide block with a labelled expand button that
 * opens the same block full size, scrolling on its own both ways, with its copy action.
 * Back, Escape or Close dismisses it and returns focus to the button.
 *
 * By default the inline block stays mounted and `renderFull` draws it again in a native modal
 * sheet — right for stateless text (code, tables). With `keepMounted` the block is never moved
 * or redrawn into a modal: on web its frame becomes a `fixed` dialog reparented to the
 * document body (see `useLiveFullscreenHost`), so no ancestor's containing block can shrink
 * it and the diagram or frame keeps its document, scroll and state. On native there is no
 * frame to preserve, so `keepMounted` falls back to the modal sheet drawing `renderFull`,
 * the noninteractive source. Moving a React element into a modal instead would unmount and
 * remount it, a second interactive session.
 */
export function MobileMarkdownFullSize({
  title,
  copyText,
  renderFull,
  expandLabel = 'Open full size',
  keepMounted = false,
  children
}: {
  /** What the block is, for the header. */
  title: string
  /** The block's source, when it has one to copy. */
  copyText?: string
  /** The block again, drawn in the sheet; the native fallback when `keepMounted` presents `children` itself on web. */
  renderFull?: () => ReactNode
  /** What the expand button announces; defaults to the shared label. */
  expandLabel?: string
  /** Present `children` full size in place on web; on native fall back to the modal sheet. */
  keepMounted?: boolean
  /** The block as it draws inline. */
  children: ReactNode
}): React.JSX.Element {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const [open, setOpen] = useState(false)
  const trigger: { current: View | null } = useRef(null)
  const closeButton: { current: View | null } = useRef(null)
  const close = useCallback(() => {
    setOpen(false)
    restoreAccessibilityFocus(trigger.current)
  }, [])
  // A native modal dismisses itself on back; the in-place presentation and the shell page
  // have no modal to do it, so both claim the key while open.
  useBackClaim(
    open && (keepMounted || Platform.OS === 'web')
      ? () => {
          close()
          return true
        }
      : null
  )
  useEscapeDismiss(open, close)
  // Web presents the mounted block itself (see useLiveFullscreenHost); everywhere else the
  // sheet below draws `renderFull` in a native modal, leaving the inline block untouched.
  const presentedInPlace = keepMounted && Platform.OS === 'web' && open
  useLiveFullscreenHost(presentedInPlace, trigger, title, close)
  const sheetOpen = open && !presentedInPlace
  useEffect(() => {
    if (presentedInPlace) {
      restoreAccessibilityFocus(closeButton.current)
    }
  }, [presentedInPlace])
  const inPlaceStyle: ViewStyle | undefined = presentedInPlace
    ? {
        // Web only: `absolute` is the valid RN value; the host hook pins the DOM node
        // to `fixed` inset 0, the viewport, whatever the transcript row does.
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        zIndex: 1000,
        paddingTop: insets.top,
        paddingBottom: insets.bottom
      }
    : undefined
  return (
    <View style={[styles.frame, presentedInPlace && styles.fullscreenFrame, inPlaceStyle]}>
      {presentedInPlace ? (
        <View key="fullscreen-header" style={styles.header}>
          <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
            {title}
          </Text>
          {copyText ? (
            <MobileSourceCopyButton text={copyText} accessibilityLabel="Copy code" />
          ) : null}
          <Pressable
            ref={closeButton}
            onPress={close}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Close full size"
          >
            <Text style={styles.close} aria-hidden>
              ✕
            </Text>
          </Pressable>
        </View>
      ) : null}
      <View key="body" style={presentedInPlace ? styles.fullscreenBody : undefined}>
        {children}
      </View>
      <Pressable
        key="expand-trigger"
        ref={trigger}
        style={[styles.expand, presentedInPlace && styles.expandHidden]}
        pointerEvents={presentedInPlace ? 'none' : 'auto'}
        aria-hidden={presentedInPlace || undefined}
        onPress={() => setOpen(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={expandLabel}
        accessibilityState={{ expanded: open }}
      >
        <Text style={styles.glyph} aria-hidden>
          ⤢
        </Text>
      </Pressable>
      {sheetOpen ? (
        <Modal key="sheet" visible animationType="slide" onRequestClose={close}>
          <FullSizeSheet title={title} copyText={copyText} onClose={close}>
            {renderFull?.()}
          </FullSizeSheet>
        </Modal>
      ) : null}
    </View>
  )
}

export function FullSizeSheet({
  title,
  copyText,
  onClose,
  children
}: {
  title: string
  copyText: string | undefined
  onClose: () => void
  children: ReactNode
}): React.JSX.Element {
  const insets = useSafeAreaInsets()
  return (
    <View style={[styles.sheet, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {copyText ? (
          <MobileSourceCopyButton text={copyText} accessibilityLabel="Copy code" />
        ) : null}
        <Pressable
          onPress={onClose}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Close full size"
        >
          <Text style={styles.close} aria-hidden>
            ✕
          </Text>
        </Pressable>
      </View>
      <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
        <ScrollView horizontal showsHorizontalScrollIndicator>
          {children}
        </ScrollView>
      </ScrollView>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  frame: {
    position: 'relative'
  },
  fullscreenFrame: {
    backgroundColor: colors.bgBase
  },
  fullscreenBody: {
    flex: 1,
    overflow: 'scroll',
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg
  },
  expandHidden: {
    opacity: 0
  },
  expand: {
    position: 'absolute',
    top: spacing.xs,
    right: spacing.xs,
    padding: spacing.xs,
    borderRadius: 6,
    backgroundColor: colors.bgRaised
  },
  glyph: {
    fontSize: 13,
    lineHeight: 14,
    color: colors.textMuted
  },
  close: {
    fontSize: 18,
    color: colors.textSecondary
  },
  sheet: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  title: {
    flex: 1,
    fontSize: typography.bodySize,
    color: colors.textPrimary
  },
  body: {
    flex: 1
  },
  bodyContent: {
    padding: spacing.lg
  }
}))
