import { vi } from 'vitest'

// Native SVG's generated components import Flow-only native subpaths outside the RN host mocks.
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Circle: 'Circle',
  Defs: 'Defs',
  G: 'G',
  LinearGradient: 'LinearGradient',
  Path: 'Path',
  Rect: 'Rect',
  Stop: 'Stop'
}))

// A suite that drives one of these mocks it again itself, and its own factory wins.
vi.mock('react-native', async () =>
  (await import('./src/test-support/native-module-stubs')).reactNativeStub()
)
vi.mock('lucide-react-native', async () =>
  (await import('./src/test-support/native-module-stubs')).lucideStub()
)
vi.mock('react-native-safe-area-context', async () =>
  (await import('./src/test-support/native-module-stubs')).safeAreaStub()
)
vi.mock('react-native-gesture-handler', async () =>
  (await import('./src/test-support/native-module-stubs')).gestureHandlerStub()
)
vi.mock('react-native-reanimated', async () =>
  (await import('./src/test-support/native-module-stubs')).reanimatedStub()
)
vi.mock('@react-native-async-storage/async-storage', async () =>
  (await import('./src/test-support/native-module-stubs')).asyncStorageStub()
)
vi.mock('expo-clipboard', async () =>
  (await import('./src/test-support/native-module-stubs')).clipboardStub()
)
vi.mock('expo-haptics', async () =>
  (await import('./src/test-support/native-module-stubs')).hapticsStub()
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
