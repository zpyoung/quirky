import { useMemo, useState } from 'react'
import { Pressable, Text } from 'react-native'
import {
  SYSTEM_EXPLORER,
  type SystemExplorerPlace
} from '../../../src/shared/behavior-review/system-explorer'
import { computerMaintenanceStyles as controls } from '../host-screen/computer-maintenance-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { LazyMobileHostToolSheet } from '../mobile-web-shell/LazyMobileHostToolSheet'

/** Opens the paths of a comparison over the review, which stays as it is underneath. */
export function MobileSystemExplorerLink({
  hostId,
  place
}: {
  hostId: string
  place: SystemExplorerPlace
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const [visible, setVisible] = useState(false)
  // A new object would load the panel again.
  const panel = useMemo(() => ({ ...SYSTEM_EXPLORER, ...place }), [place])
  return (
    <>
      <Pressable
        accessibilityRole="button"
        style={controls.button}
        onPress={() => setVisible(true)}
      >
        <Text style={controls.buttonLabel}>
          {t('session.behavior.explore', 'Show in System Explorer')}
        </Text>
      </Pressable>
      {visible ? (
        <LazyMobileHostToolSheet
          hostId={hostId}
          tool="plugins"
          panel={panel}
          dismiss={() => setVisible(false)}
        />
      ) : null}
    </>
  )
}
