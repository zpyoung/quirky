import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobilePluginPanels } from '../mobile-web-shell/MobilePluginPanels'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'

export function MobilePluginPanelsControl({ hostId }: { hostId: string }) {
  const t = useMobileTranslation()
  const [visible, setVisible] = useState(false)
  return (
    <>
      <Pressable accessibilityRole="button" style={styles.button} onPress={() => setVisible(true)}>
        <Text style={styles.buttonLabel}>{t('host.plugins.open', 'Open plugins')}</Text>
      </Pressable>
      {visible ? <MobilePluginPanels hostId={hostId} dismiss={() => setVisible(false)} /> : null}
    </>
  )
}
