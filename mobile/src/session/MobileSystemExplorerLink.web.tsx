import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import {
  SYSTEM_EXPLORER,
  type SystemExplorerPlace
} from '../../../src/shared/behavior-review/system-explorer'
import { computerMaintenanceStyles as controls } from '../host-screen/computer-maintenance-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useNativeVerbs } from '../mobile-web-shell/bridge/use-native-verbs'

/** Draws nothing where the app on this phone can't open a plugin panel over the page. */
export function MobileSystemExplorerLink({
  place
}: {
  hostId: string
  place: SystemExplorerPlace
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const { canOpenHostTool, openHostTool } = useNativeVerbs()
  const [failed, setFailed] = useState(false)
  if (!canOpenHostTool) {
    return null
  }
  return (
    <>
      <Pressable
        accessibilityRole="button"
        style={controls.button}
        onPress={() => {
          setFailed(false)
          void openHostTool('plugins', { ...SYSTEM_EXPLORER, ...place }).catch(() =>
            setFailed(true)
          )
        }}
      >
        <Text style={controls.buttonLabel}>
          {t('session.behavior.explore', 'Show in System Explorer')}
        </Text>
      </Pressable>
      {failed ? (
        <Text accessibilityRole="alert" style={controls.error}>
          {t('host.tools.launchFailed', 'Could not open the host tool in the Quirky app.')}
        </Text>
      ) : null}
    </>
  )
}
