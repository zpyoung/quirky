import { useCallback, useEffect, useState } from 'react'
import { AppState, Linking, Text, View } from 'react-native'
import { useFocusEffect, useNavigation, useNavigationContainerRef, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  QuirkyMobileWebShellView,
  parseMobileWebShellLoadState
} from '../../modules/quirky-mobile-web-shell/src'
import { HostRouteNoticeBanner } from '../components/HostRouteNoticeBanner'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { BridgeInitRoute } from './bridge/bridge-envelope'
import type { BridgeClearableRouteParam } from './bridge/bridge-route-update'
import type {
  MobileWebShellSessionState,
  MobileWebShellUpdateNotice
} from './mobile-web-shell-session-contract'
import {
  formatMobileWebShellDevFacts,
  isDevelopmentBuild,
  useMobileWebShellDroppedFrames
} from './mobile-web-shell-dev-facts'
import { cancelledShellNavigationTarget } from './cancelled-navigation-target'
import { playPageHaptic } from './page-haptics'
import { useMobileWebShellBridge } from './use-mobile-web-shell-bridge'
import type { MobileWebShellRuntime } from './mobile-web-shell-runtime'
import { useKeyboardOcclusion } from '../platform/keyboard-occlusion'
import { useNativeDeviceVerbs } from '../platform/use-native-device-verbs'
import { tryOpenExternalLink } from '../platform/external-link'
import { useNativePdfViewer } from '../platform/native-pdf-view'
import { useShellPageBack } from './use-shell-page-back'
import { useShellStackPop } from './use-shell-stack-pop'
import { useMobileWebShellSession } from './use-mobile-web-shell-session'
import { usePageHostSnapshot } from './use-page-host-snapshot'
import { useReportedHostAreaServing } from './host-area-serving'
import { isHostRouteOf } from './page-route-policy'
import { nativeStackReturn } from './native-stack-return'
import { usePageLocationOnFold } from './page-location-on-fold'
import { useResponsiveLayout } from '../layout/responsive-layout'
import {
  linkOpenParamsSchema,
  storageReadParamsSchema,
  type BridgeNativeVerb
} from './bridge/bridge-native-verbs'
import { hostToolOpenParamsSchema, type MobileHostToolOpen } from './bridge/bridge-host-tool-verb'
import { BRIDGE_DEVICE_ROW_VERB, deviceRowParamsSchema } from './bridge/bridge-device-row'
import { processDeviceStore } from '../device-store/device-store'
import { useAppLeavesForeground } from './use-app-leaves-foreground'
import { SHELL_OPENING_LABEL, ShellPageCover } from './ShellWaitingFrame'
import { pageSafeAreaInsets, usePublishedSafeAreaInsets } from './page-safe-area-insets'
import { ShellStateScreen } from './ShellStateScreen'
import { hostProfileUnreadableLine, pageFaultLine } from './shell-lifecycle-log'
import { recordShellLifecycleLine } from './shell-lifecycle-line-recorder'
import { LazyMobileHostToolSheet } from './LazyMobileHostToolSheet'

/** Says what happened and what is on screen because of it, and claims nothing else: the shell does
 *  not schedule a second attempt, so this must not promise one. */
function updateNoticeMessage(notice: MobileWebShellUpdateNotice): string {
  switch (notice) {
    case 'update-failed':
      return "Couldn't download the latest app from this host. Showing the last version that worked."
  }
}

function DevFacts({
  state,
  droppedBinaryFrames
}: {
  state: Extract<MobileWebShellSessionState, { kind: 'ready' }>
  droppedBinaryFrames: number
}) {
  useMobileColorScheme()
  if (!isDevelopmentBuild()) {
    return null
  }
  return (
    <View style={styles.devFacts} pointerEvents="none">
      <Text style={styles.devFactsText} testID="mobile-web-shell-dev-facts">
        {formatMobileWebShellDevFacts({
          buildId: state.buildId,
          totalBytes: state.totalBytes,
          elapsedMs: state.elapsedMs,
          droppedBinaryFrames
        })}
      </Text>
    </View>
  )
}

export type MobileWebShellScreenProps = {
  hostId: string
  /** The screen this shell stands in for, which the page cannot derive from a document served at `/`. */
  route: BridgeInitRoute
  /** False for the catch-all, whose pathnames have no screen in this app. */
  appNamesRoute?: boolean
  /**
   * The page applied a one-shot route param and asks for it to be erased (ruling 34), naming what
   * it applied. Only a caller that put one on the route ever hears this, and the comparison is
   * that caller's: it holds the param, and a tap that moved on since leaves a newer value there.
   */
  onRouteParamClear?: (param: BridgeClearableRouteParam, value: string) => void
  runtime?: MobileWebShellRuntime
}

/**
 * The hybrid shell route's screen: one generation, rendered by the native view, or the plain state
 * that says why it is not.
 *
 * A new session id remounts the native view and gives the screen a different document; a matching
 * detached spare already has the isolation fences that a cold mount would install.
 */
export function MobileWebShellScreen({
  hostId,
  route,
  appNamesRoute,
  onRouteParamClear,
  runtime
}: MobileWebShellScreenProps) {
  const colorScheme = useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const navigation = useNavigation()
  const navigationContainer = useNavigationContainerRef()
  const popShellStack = useShellStackPop()
  const { isWideLayout } = useResponsiveLayout()
  const { droppedBinaryFrames, reportDroppedBinaryFrames } = useMobileWebShellDroppedFrames()
  const {
    state,
    pageRoutes,
    pageRouteGrants,
    routeGrants,
    updateNotice,
    retry,
    reportShellFailure,
    reportDocumentStarted,
    reportDocumentLoaded,
    reportPageReady,
    reportPagePainted,
    reportPageBackClaim,
    pageReady,
    pageFrame,
    backClaimed,
    ownsHostArea
  } = useMobileWebShellSession({
    hostId,
    routePathname: route.pathname,
    wide: isWideLayout,
    appNamesRoute,
    runtime
  })
  // Full screen from the download on, as on a phone; while checking, nobody knows the page owns it.
  useReportedHostAreaServing(ownsHostArea && state.kind !== 'checking')
  // Which mount the notice was dismissed on, not whether it was: a later refusal opens its own
  // generation under a new session id, so it is not silenced by a tap on the one before it.
  const [noticeDismissedFor, setNoticeDismissedFor] = useState<string | null>(null)
  const [hostTool, setHostTool] = useState<(MobileHostToolOpen & { sessionId: string }) | null>(
    null
  )
  const noticeShown =
    updateNotice !== null && state.kind === 'ready' && noticeDismissedFor !== state.sessionId
  // The page cannot see the IME for itself: edge-to-edge makes `adjustResize` inert and the view's
  // IME insets are zeroed, so `visualViewport` never shrinks. The keyboard covers the view like a
  // native screen, and the page lifts by the height native screens read.
  const keyboardInset = Math.max(0, useKeyboardOcclusion())
  const pageInsets = pageSafeAreaInsets({ insets, topCovered: noticeShown })
  const {
    snapshot,
    unreadable,
    retry: retryHostSnapshot,
    readStorage,
    refreshStorage,
    writeStorage,
    readWorkspaceKey
  } = usePageHostSnapshot(hostId, route.pathname, ownsHostArea)
  // Declared before the bridge so the handler it is handed already belongs to this session: the
  // media verbs hold staged files, and a registry born after the host would outlive the page.
  const serveDeviceVerb = useNativeDeviceVerbs(state.kind === 'ready' ? state.sessionId : null)
  const servePdfView = useNativePdfViewer(hostId, state.kind === 'ready' ? state.sessionId : null)
  const serveFileHandoff = useNativePdfViewer(
    hostId,
    state.kind === 'ready' ? state.sessionId : null,
    'handoff'
  )
  // The storage read is the shell's own store rather than the device's, scoped to this host.
  const serveNativeVerb = (verb: BridgeNativeVerb, params: unknown): Promise<unknown> => {
    if (verb === BRIDGE_DEVICE_ROW_VERB) {
      const row = deviceRowParamsSchema.parse(params)
      const store = processDeviceStore()
      return row.action === 'read'
        ? store.read(hostId, row.table, [row.key])
        : store.write(hostId, row.table, [{ key: row.key, value: row.value }])
    }
    if (verb === 'native.storage.read') {
      return readWorkspaceKey(storageReadParamsSchema.parse(params).key).then((value) => ({
        value
      }))
    }
    if (verb === 'native.link.open') {
      const { url } = linkOpenParamsSchema.parse(params)
      return tryOpenExternalLink(url).then((opened) => ({ opened }))
    }
    if (verb === 'native.pdf.view') {
      return servePdfView(params)
    }
    if (verb === 'native.file.handoff') {
      return serveFileHandoff(params)
    }
    if (verb === 'native.host.tool') {
      if (state.kind !== 'ready') {
        return Promise.reject(new Error('The phone shell is not ready.'))
      }
      setHostTool({ sessionId: state.sessionId, ...hostToolOpenParamsSchema.parse(params) })
      return Promise.resolve({ opened: true })
    }
    return serveDeviceVerb(verb, params)
  }
  // Straight to the system handler, and the one opener the shell has: the page's `externalLink`
  // notify and a cancelled top-frame navigation both arrive here already filtered. The only failure
  // left is a device with nothing registered for the scheme -- a `mailto:` on a phone with no mail
  // account. Reported rather than swallowed, because nothing crosses back for either path, and not
  // rethrown, because both run on a native frame handler.
  const openUrlForPage = (url: string) => {
    void Linking.openURL(url).catch((error: unknown) => {
      console.warn('[web-shell] could not open a URL for the page', { url, error })
    })
  }
  const openPageRoute = (href: string) => {
    // A screen already on the stack is returned to, as system Back would, rather than pushed twice.
    const rootState = navigationContainer.getRootState()
    const onStack = rootState ? nativeStackReturn(rootState, href) : null
    if (onStack === 'current') {
      return
    }
    if (onStack) {
      navigation.dispatch({
        type: 'POP',
        payload: { count: onStack.count },
        target: onStack.target,
        source: onStack.source
      })
      return
    }
    // Wide, this host's route is the area-owning session below: back to it, or in place of this
    // one from a cold deep link, never a second on top. `dismissTo` takes the href's params.
    if (isWideLayout && isHostRouteOf(href, hostId)) {
      router.dismissTo(href)
      return
    }
    router.push(href)
  }
  const holdPageLocation = usePageLocationOnFold(
    isWideLayout,
    () => navigation.isFocused(),
    openPageRoute
  )

  const bridge = useMobileWebShellBridge({
    hostId,
    route,
    safeAreaInsets: pageInsets,
    keyboardInset,
    colorScheme,
    pageRoutes,
    pageRouteGrants,
    routeGrants: routeGrants.includes('storage')
      ? [...routeGrants, BRIDGE_DEVICE_ROW_VERB]
      : routeGrants,
    ownsHostArea,
    session: state,
    sessionEstablished: pageReady,
    snapshot,
    readStorage,
    onStorageWrite: writeStorage,
    // Reported as the document failing to load, which is what it is: the document loaded and never
    // produced a tree. That reason drops this generation and downloads once, so a page broken by
    // bytes this host has since replaced recovers, and a page broken by its own code stops at the
    // failure screen instead of a blank one.
    // Must not throw: it runs inside the page's own error boundary on one side and the native frame
    // handler on the other, and neither has anywhere to put a throw.
    onPageFault: (error) => {
      console.warn('[web-shell] the page faulted', error)
      recordShellLifecycleLine(hostId, pageFaultLine(error))
      reportShellFailure('document-load-failed')
    },
    // The `init` this ready is answered with is already built from the app's writes, which reach
    // the map as they are made. This re-seats that map on the store afterwards, for the key whose
    // write never persisted, and it runs on every ask because a document that reloads inside this
    // mount asks again.
    onPageReady: () => {
      reportPageReady()
      void refreshStorage()
    },
    // The one thing that says the page is something to look at. The cover below stays up until it
    // lands.
    onPagePainted: reportPagePainted,
    // While this is true the key below belongs to the page, not to the stack this screen sits on.
    onPageBackClaim: reportPageBackClaim,
    onPageLocation: (href) => holdPageLocation(href, ownsHostArea),
    onRouteParamClear: (param, value) => {
      onRouteParamClear?.(param, value)
    },
    // `document-load-failed` because that is what happens: the document loads and the page refuses
    // the session, so no tree is ever built. The refetch it costs is wasted on a route this shell
    // produced, and the second report is terminal, which is the failure screen this deserves.
    // Logged by the host's `route-refused` diagnostic, which carries the issue, in the same call.
    onRouteRefused: (issue) => {
      console.warn('[web-shell] refused to open this screen', issue)
      reportShellFailure('document-load-failed')
    },
    // Pushed, never replaced: the page stays mounted underneath, so Back reveals it with no
    // download and no second `init`.
    onNavigate: openPageRoute,
    // Answered on this device and never forwarded; the host holds it to the verb table first.
    serveNativeVerb,
    // Straight to the system handler. The envelope allowlisted the scheme before this ran, so the
    // only failure left is a device with nothing registered for it — a `mailto:` on a phone with no
    // mail account. Reported rather than swallowed: nothing crosses back for a notify, so this is
    // the one dead tap the verb does not rule out, and silence is what would hide it. Still not
    // rethrown, because this runs on the native frame handler.
    // The same opener a cancelled top-frame navigation takes, hoisted above this call so both
    // paths are one function: its body is the `Linking.openURL` and the warning this handler
    // carried inline.
    onExternalLink: openUrlForPage,
    // The app's own haptics, reached through one mapping rather than a second copy of the
    // `Platform.OS` split. Nothing crosses back and nothing can fail: each function already
    // swallows its own rejection on the device.
    onHaptic: playPageHaptic,
    // The page's own Back goes nowhere: it holds the one history entry the entry wrote, so the only
    // stack to pop is this one.
    onNavigateBack: popShellStack,
    // A dropped screencast frame leaves no other trace on a device: the stream stays up by design
    // and the diagnostic beside it prints once per host.
    onBinaryFramesDropped: reportDroppedBinaryFrames
  })
  useAppLeavesForeground(bridge.sendAppInactive)
  const prewarmNextPage = bridge.prewarmNextPage
  useFocusEffect(
    useCallback(() => {
      if (pageFrame === 'painted' && AppState.currentState === 'active') {
        prewarmNextPage()
      }
    }, [pageFrame, prewarmNextPage])
  )

  // A route that moved under a screen that stayed mounted: the session route keeps `paneKey` out
  // of its key so a notification tap for another pane is a tab switch rather than a page reload,
  // and this is how the page hears about it. Nothing is tracked here — which route the page has,
  // and which one is still owed it, belong to the host, which outlives any one run of this effect.
  // All this says is what the screen is on now: a route that did not move is dropped there, and a
  // frame in flight when this re-runs is not disturbed by it.
  const publishRoute = bridge.publishRoute
  useEffect(() => {
    publishRoute(route)
  }, [publishRoute, route])

  usePublishedSafeAreaInsets(bridge.publishSafeAreaInsets, pageInsets)
  // Every keyboard event, a height change while open included, so the page never holds a stale one.
  const publishKeyboardInset = bridge.publishKeyboardInset
  useEffect(() => {
    publishKeyboardInset(keyboardInset)
  }, [publishKeyboardInset, keyboardInset])

  // The navigation object rather than the router: what this takes away is this screen's own place
  // on the stack, which is a screen option, and the router has no member that says it.
  useShellPageBack({
    claimed: backClaimed,
    isFocused: () => navigation.isFocused(),
    sendBack: bridge.sendBack,
    setOptions: navigation.setOptions
  })

  // Profile failures preserve verified bundle bytes and retry the device store.
  useEffect(() => {
    if (unreadable) {
      console.warn('[web-shell] this host could not be read from the app store')
      reportShellFailure('host-profile-unreadable')
    }
  }, [reportShellFailure, unreadable])
  // Log-only and separate, so the failure effect above keeps its own dependencies.
  useEffect(() => {
    if (unreadable) {
      recordShellLifecycleLine(hostId, hostProfileUnreadableLine())
    }
  }, [hostId, unreadable])

  if (state.kind !== 'ready') {
    return (
      <ShellStateScreen
        hostId={hostId}
        state={state}
        onRetry={() => {
          if (unreadable) {
            retryHostSnapshot()
          }
          retry()
        }}
        host={snapshot?.host ?? null}
      />
    )
  }
  return (
    <View
      style={[
        styles.shellRoot,
        // Edge-to-edge like a native screen: the page pads for the bars itself from the insets
        // `init` carries. The banner takes the status bar strip when it shows.
        { paddingTop: noticeShown ? insets.top : 0 }
      ]}
      testID="mobile-web-shell-ready"
    >
      {/* Above the page and dismissible, never in front of it: the workspace below this line
          works, and the only thing that did not happen is the update to a newer one. */}
      {updateNotice !== null && noticeShown && (
        <HostRouteNoticeBanner
          message={updateNoticeMessage(updateNotice)}
          tone="failure"
          onDismiss={() => setNoticeDismissedFor(state.sessionId)}
        />
      )}
      <QuirkyMobileWebShellView
        key={state.sessionId}
        ref={bridge.viewRef}
        style={styles.shellView}
        generationDirectory={state.generationDirectory}
        sessionId={state.sessionId}
        bridgeEnabled={bridge.bridgeEnabled}
        onBridgeMessage={bridge.onBridgeMessage}
        onExternalNavigation={(event) => {
          const target = cancelledShellNavigationTarget(event.nativeEvent.url)
          if (target === null) {
            // Cancelled and not openable. Nothing naming the shell's own document reaches here:
            // the shell refuses that without offering it, whatever asked. What lands here and is
            // dropped is a URL outside the three allowed schemes. Silent, as every cancelled
            // navigation was before this event existed.
            return
          }
          openUrlForPage(target)
        }}
        onLoadState={(event) => {
          const parsed = parseMobileWebShellLoadState(event.nativeEvent)
          if (parsed?.state === 'failed') {
            reportShellFailure(parsed.reason)
            return
          }
          // A finished document is not a working one. The WebView says the response committed; only
          // the page's own first frame says its code ran, so this is where the wait for it starts.
          if (parsed?.state === 'ready') {
            reportDocumentLoaded()
            return
          }
          // The view is drawing the document it is leaving until the new one paints, so the cover
          // goes back up here rather than on the `ready` that follows it.
          if (parsed?.state === 'loading') {
            reportDocumentStarted()
          }
        }}
      />
      {hostTool?.sessionId === state.sessionId ? (
        <LazyMobileHostToolSheet
          hostId={hostId}
          tool={hostTool.tool}
          panel={hostTool.tool === 'plugins' ? hostTool.panel : undefined}
          dismiss={() => setHostTool(null)}
        />
      ) : null}
      <ShellPageCover label={SHELL_OPENING_LABEL} visible={pageFrame === 'unpainted'} />
      <DevFacts state={state} droppedBinaryFrames={droppedBinaryFrames} />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  shellRoot: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  shellView: {
    flex: 1
  },
  devFacts: {
    position: 'absolute',
    left: spacing.sm,
    bottom: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.button,
    backgroundColor: colors.bgPanel
  },
  devFactsText: {
    fontSize: typography.metaSize,
    color: colors.textMuted
  }
}))
