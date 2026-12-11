import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useNativeVerbs } from '../mobile-web-shell/bridge/use-native-verbs'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'

export function MobilePluginPanelsControl(_props: { hostId: string }) {
  const t = useMobileTranslation()
  const { canOpenPluginPanels, openPluginPanels } = useNativeVerbs()
  const [failed, setFailed] = useState(false)
  if (!canOpenPluginPanels) {
    return (
      <Text style={styles.secondary}>
        {t('host.plugins.updateApp', 'Update the Quirky app on this phone to open plugin panels.')}
      </Text>
    )
  }
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        style={styles.button}
        onPress={() => {
          setFailed(false)
          void openPluginPanels().catch(() => setFailed(true))
        }}
      >
        <Text style={styles.buttonLabel}>{t('host.plugins.open', 'Open plugins')}</Text>
      </Pressable>
      {failed ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {t('host.plugins.launchFailed', 'Could not open plugins in the Quirky app.')}
        </Text>
      ) : null}
    </View>
  )
}
