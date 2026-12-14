import { useEffect, type ComponentType } from 'react'
import { ScrollView } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { colors } from '../src/theme/mobile-theme'
import { startMobileAppearance } from '../src/theme/mobile-appearance'
import { useMobileColorScheme } from '../src/theme/use-mobile-color-scheme'

/**
 * The shell a native render check mounts one real screen part in: the app's safe area, appearance
 * and colors, and a scroll view that lets a tap land while the keyboard is up, as the Bots screen's
 * does. No router, pairing or network. It ships only in a CI build whose entry is a
 * `*.entry.tsx` file here; the app's own entry never imports it.
 */
export function RenderCheckRoot({ scene: Scene }: { scene: ComponentType }) {
  const scheme = useMobileColorScheme()
  useEffect(() => {
    void startMobileAppearance()
  }, [])
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bgBase }}>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <ScrollView keyboardShouldPersistTaps="handled">
          <Scene />
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  )
}
