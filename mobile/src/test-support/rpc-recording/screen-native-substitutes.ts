import { useEffect } from 'react'
import { inertIconModule, inertNativeElements } from './inert-native-elements'
import { partialNativeModule } from './native-module-traps'

/** List a member only together with the recording that reads it. */
export function screenNativeSubstitutes(): Map<string, unknown> {
  return new Map<string, unknown>([
    [
      'react-native-safe-area-context',
      partialNativeModule('react-native-safe-area-context', {
        ...inertNativeElements(['SafeAreaView']),
        useSafeAreaInsets: () => SAFE_AREA_INSETS
      })
    ],
    [
      'expo-router',
      // One router per recording, so a screen that closes over it keeps a stable callback.
      partialNativeModule('expo-router', {
        useRouter: constantRouter,
        useFocusEffect,
        useLocalSearchParams: constantRoute
      })
    ],
    ['lucide-react-native', inertIconModule()]
  ])
}

const ROUTER = { push: () => {}, replace: () => {}, back: () => {}, dismiss: () => {} }
function constantRouter(): typeof ROUTER {
  return ROUTER
}

/** Focus is mount, so focus cleanup records at unmount and blur is never recorded. */
function useFocusEffect(effect: () => (() => void) | void): void {
  useEffect(effect, [effect])
}

/** A pinned route; only `tasks.route-repo-list` reads it. */
const ROUTE = { hostId: 'host-1' }
function constantRoute(): typeof ROUTE {
  return ROUTE
}

/** A phone's insets, fixed the way the window size is. Nothing here is measured. */
const SAFE_AREA_INSETS = { top: 47, right: 0, bottom: 34, left: 0 }

const ABSOLUTE_FILL = { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }

/** The same merge the real `flatten` does, and pure, so a screen reading one style sees it. */
function flattenStyle(style: unknown): unknown {
  if (!Array.isArray(style)) {
    return style ?? {}
  }
  return Object.assign({}, ...style.map((entry) => flattenStyle(entry)))
}

/** The react-native primitives and module members a mounted screen reads. */
export function reactNativeScreenMembers(): Record<string, unknown> {
  return {
    ...inertNativeElements([
      'ActivityIndicator',
      'FlatList',
      'Pressable',
      'RefreshControl',
      'SectionList',
      'Text',
      'TextInput',
      'View'
    ]),
    StyleSheet: {
      create: (sheet: unknown) => sheet,
      flatten: flattenStyle,
      hairlineWidth: 1,
      absoluteFill: ABSOLUTE_FILL,
      absoluteFillObject: ABSOLUTE_FILL
    }
  }
}
