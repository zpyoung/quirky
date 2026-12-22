import { vi } from 'vitest'

/**
 * Inert stand-ins for the native packages a mounted component imports. `vitest.setup.ts` installs
 * them for every suite, so a test declares only what it drives:
 *
 *   vi.mock('react-native', async () =>
 *     (await import('../test-support/native-module-stubs')).reactNativeStub({ Platform: … })
 *   )
 */

const subscription = () => ({ remove: () => {} })
const identity = <T>(value: T): T => value
const fill = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }

export function platformStub(os: 'ios' | 'android' | 'web') {
  return {
    OS: os,
    select: (choices: Record<string, unknown>) =>
      choices[os] ?? (os === 'web' ? undefined : choices.native) ?? choices.default
  }
}

export function reactNativeStub(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    AccessibilityInfo: {
      addEventListener: subscription,
      isReduceMotionEnabled: async () => false
    },
    ActivityIndicator: 'ActivityIndicator',
    Alert: { alert: vi.fn() },
    Animated: {
      Text: 'Text',
      View: 'Animated.View',
      Value: class {
        setValue(): void {}
      },
      loop: identity,
      sequence: () => ({ start: vi.fn(), stop: vi.fn() }),
      timing: () => ({ start: vi.fn(), stop: vi.fn() })
    },
    AppState: { currentState: 'active', addEventListener: subscription },
    BackHandler: { addEventListener: subscription },
    FlatList: 'FlatList',
    Image: 'Image',
    Keyboard: { addListener: subscription, dismiss: vi.fn(), metrics: () => null },
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    Linking: { openURL: vi.fn(async () => true) },
    Modal: 'Modal',
    PanResponder: { create: () => ({ panHandlers: {} }) },
    PixelRatio: { get: () => 2 },
    Platform: platformStub('ios'),
    Pressable: 'Pressable',
    RefreshControl: 'RefreshControl',
    ScrollView: 'ScrollView',
    SectionList: 'SectionList',
    StyleSheet: {
      absoluteFill: fill,
      absoluteFillObject: fill,
      create: identity,
      hairlineWidth: 1
    },
    Switch: 'Switch',
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    ...overrides
  }
}

/** Every icon as an element named after itself, so a tree reads the icon a component chose. */
export function lucideStub(): Record<string, unknown> {
  return new Proxy<Record<string, unknown>>(
    {},
    {
      get: (_target, name) =>
        typeof name === 'symbol' || name === 'then' || name === '__esModule' ? undefined : name,
      has: () => true
    }
  )
}

export function safeAreaStub(insets: Record<string, number> = {}): Record<string, unknown> {
  return {
    SafeAreaView: 'SafeAreaView',
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0, ...insets })
  }
}

export function gestureHandlerStub(): Record<string, unknown> {
  const chain: Record<string, unknown> = new Proxy(
    {},
    { get: (_target, name) => (typeof name === 'symbol' ? undefined : () => chain) }
  )
  return {
    Gesture: {
      Native: () => chain,
      Pan: () => chain,
      Pinch: () => chain,
      Simultaneous: () => ({})
    },
    GestureDetector: 'GestureDetector',
    GestureHandlerRootView: 'GestureHandlerRootView'
  }
}

export function reanimatedStub(): Record<string, unknown> {
  return {
    default: { ScrollView: 'AnimatedScrollView', View: 'AnimatedView' },
    Extrapolation: { CLAMP: 'clamp' },
    interpolate: () => 0,
    runOnJS: identity,
    useAnimatedScrollHandler: () => () => {},
    useAnimatedStyle: () => ({}),
    useSharedValue: <T>(value: T) => ({ value }),
    withSpring: identity,
    withTiming: identity
  }
}

export function asyncStorageStub(): Record<string, unknown> {
  return {
    default: {
      getItem: vi.fn(async () => null),
      removeItem: vi.fn(async () => {}),
      setItem: vi.fn(async () => {})
    }
  }
}

export function clipboardStub(): Record<string, unknown> {
  return { getStringAsync: vi.fn(async () => ''), setStringAsync: vi.fn(async () => true) }
}

export function hapticsStub(): Record<string, unknown> {
  return {
    AndroidHaptics: {},
    ImpactFeedbackStyle: {},
    NotificationFeedbackType: {},
    impactAsync: vi.fn(async () => {}),
    notificationAsync: vi.fn(async () => {}),
    performAndroidHapticsAsync: vi.fn(async () => {}),
    selectionAsync: vi.fn(async () => {})
  }
}
