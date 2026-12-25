import { ScrollView, Text } from 'react-native'
import { computerMaintenanceStyles as controls } from '../host-screen/computer-maintenance-styles'
import { MobileMcpServers } from '../host-screen/MobileMcpServers'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useHostClient } from '../transport/host-client-hooks'
import type { MobileHostTool, MobileHostToolPanel } from './bridge/bridge-host-tool-verb'
import { MobileHostToolModal } from './MobileHostToolModal'
import { MobilePluginPanels } from './MobilePluginPanels'

function MobileMcpTool({ hostId, dismiss }: { hostId: string; dismiss: () => void }) {
  const t = useMobileTranslation()
  const { client, clientId, state } = useHostClient(hostId)
  return (
    <MobileHostToolModal
      title={t('host.mcp.title', 'MCP servers')}
      action={t('common.close', 'Close')}
      onClose={dismiss}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {client && state === 'connected' ? (
          <MobileMcpServers key={clientId ?? hostId} client={client} />
        ) : (
          <Text style={controls.error}>
            {t('host.mcp.disconnected', 'Connect to the host to manage its MCP servers.')}
          </Text>
        )}
      </ScrollView>
    </MobileHostToolModal>
  )
}

export function MobileHostToolSheet({
  hostId,
  tool,
  panel,
  dismiss
}: {
  hostId: string
  tool: MobileHostTool
  panel?: MobileHostToolPanel | undefined
  dismiss: () => void
}) {
  return tool === 'plugins' ? (
    <MobilePluginPanels hostId={hostId} place={panel} dismiss={dismiss} />
  ) : (
    <MobileMcpTool hostId={hostId} dismiss={dismiss} />
  )
}

const styles = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.md, paddingBottom: spacing.md }
}))
