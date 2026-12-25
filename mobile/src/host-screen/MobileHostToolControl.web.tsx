import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useNativeVerbs } from '../mobile-web-shell/bridge/use-native-verbs'
import type { MobileHostTool } from '../mobile-web-shell/bridge/bridge-host-tool-verb'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'

export function MobileHostToolControl({ tool }: { hostId: string; tool: MobileHostTool }) {
  const t = useMobileTranslation()
  const { canOpenHostTool, openHostTool } = useNativeVerbs()
  const [failed, setFailed] = useState(false)
  if (!canOpenHostTool) {
    return (
      <Text style={styles.secondary}>
        {t('host.tools.updateApp', 'Update the Quirky app on this phone to open host tools.')}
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
          void openHostTool(tool).catch(() => setFailed(true))
        }}
      >
        <Text style={styles.buttonLabel}>
          {tool === 'mcp'
            ? t('host.mcp.open', 'Manage MCP servers')
            : t('host.plugins.open', 'Open plugins')}
        </Text>
      </Pressable>
      {failed ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {t('host.tools.launchFailed', 'Could not open the host tool in the Quirky app.')}
        </Text>
      ) : null}
    </View>
  )
}
