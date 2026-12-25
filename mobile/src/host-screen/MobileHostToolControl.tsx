import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { LazyMobileHostToolSheet } from '../mobile-web-shell/LazyMobileHostToolSheet'
import type { MobileHostTool } from '../mobile-web-shell/bridge/bridge-host-tool-verb'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'

export function MobileHostToolControl({ hostId, tool }: { hostId: string; tool: MobileHostTool }) {
  const t = useMobileTranslation()
  const [visible, setVisible] = useState(false)
  return (
    <>
      <Pressable accessibilityRole="button" style={styles.button} onPress={() => setVisible(true)}>
        <Text style={styles.buttonLabel}>
          {tool === 'mcp'
            ? t('host.mcp.open', 'Manage MCP servers')
            : t('host.plugins.open', 'Open plugins')}
        </Text>
      </Pressable>
      {visible ? (
        <LazyMobileHostToolSheet hostId={hostId} tool={tool} dismiss={() => setVisible(false)} />
      ) : null}
    </>
  )
}
