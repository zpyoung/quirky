import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction
} from 'react'
import { Platform, StyleSheet, View } from 'react-native'
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  useSafeAreaFrame,
  useSafeAreaInsets,
  type EdgeInsets
} from 'react-native-safe-area-context'
import { SideRailProvider, sideRailEdge } from './side-rail'

const WindowSafeAreaInsetsContext = createContext<EdgeInsets | null>(null)
const SideRailReleaseContext = createContext<Dispatch<SetStateAction<number>> | null>(null)

/**
 * Lays the app out clear of the window's side insets, which landscape brings: the iPhone sensor
 * housing, an Android side navigation bar or cutout. Below it the insets and frame describe the
 * padded area, so no screen pads a side twice or sizes past it.
 * Nesting one is safe: it pads only what an outer one left unpadded.
 */
export function SideSafeArea({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets()
  const frame = useSafeAreaFrame()
  const [releases, setReleases] = useState(0)
  const railEdge = sideRailEdge(insets)
  const released = releases > 0 ? railEdge : null
  const left = released === 'left' ? 0 : insets.left
  const right = released === 'right' ? 0 : insets.right
  const areaInsets = useMemo(
    () => ({ ...insets, left: insets.left - left, right: insets.right - right }),
    [insets, left, right]
  )
  const areaFrame = useMemo(
    () => ({ ...frame, x: frame.x + left, width: Math.max(0, frame.width - left - right) }),
    [frame, left, right]
  )
  const area = (
    <WindowSafeAreaInsetsContext.Provider value={insets}>
      <SafeAreaFrameContext.Provider value={areaFrame}>
        <SafeAreaInsetsContext.Provider value={areaInsets}>
          <SideRailReleaseContext.Provider value={setReleases}>
            {children}
          </SideRailReleaseContext.Provider>
        </SafeAreaInsetsContext.Provider>
      </SafeAreaFrameContext.Provider>
    </WindowSafeAreaInsetsContext.Provider>
  )
  // A native SafeAreaView measures against the nearest native provider rather than the context, so
  // one goes inside the padding; on the web it reads the context.
  return (
    <View style={[styles.area, { paddingLeft: left, paddingRight: right }]}>
      <SideRailProvider
        edge={released ? null : railEdge}
        width={railEdge ? insets[railEdge] : 0}
        bottom={insets.bottom}
      >
        {Platform.OS === 'web' ? area : <SafeAreaProvider>{area}</SafeAreaProvider>}
      </SideRailProvider>
    </View>
  )
}

// A layout whose screens reach the Duo's status-bar rail themselves keeps it unpadded while mounted.
// Pages then get the rail's width as an inset and draw in it; native views beneath wrap themselves in SideSafeArea.
export function useReleasedSideRail(release: boolean): void {
  const setReleases = useContext(SideRailReleaseContext)
  useEffect(() => {
    if (!release || setReleases === null) {
      return
    }
    setReleases((count) => count + 1)
    return () => setReleases((count) => count - 1)
  }, [release, setReleases])
}

/** The window's insets, for a Modal: it opens a window of its own, outside `SideSafeArea`. */
export function useWindowSafeAreaInsets(): EdgeInsets {
  const insets = useSafeAreaInsets()
  return useContext(WindowSafeAreaInsetsContext) ?? insets
}

const styles = StyleSheet.create({
  area: { flex: 1 }
})
