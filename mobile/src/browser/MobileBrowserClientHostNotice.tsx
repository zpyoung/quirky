import { Laptop } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { resolveRemoteFailureExternalUrl } from '../../../src/shared/browser-url'
import { openExternalLink } from '../platform/external-link'
import { colors } from '../theme/mobile-theme'
import { mobileBrowserPaneStyles as styles } from './mobile-browser-pane-styles'
import type { RuntimeMobileSessionBrowserClientHost } from '../../../src/shared/runtime-mobile-session-tab-contracts'

export function MobileBrowserClientHostNotice({
  clientHost,
  url
}: {
  clientHost: RuntimeMobileSessionBrowserClientHost
  url: string
}) {
  const { deviceName, offline } = clientHost
  const target = resolveRemoteFailureExternalUrl(url)
  return (
    <View style={styles.overlay}>
      <Laptop size={24} color={colors.textSecondary} />
      <Text style={styles.dialogTitle}>
        {offline
          ? deviceName
            ? `${deviceName} is offline`
            : 'The computer showing this page is offline'
          : deviceName
            ? `Open on ${deviceName}`
            : 'Open on another computer'}
      </Text>
      {target ? (
        <Pressable
          accessibilityRole="button"
          style={styles.dialogButton}
          onPress={() => openExternalLink(target)}
        >
          <Text style={styles.dialogButtonText}>Open in system browser</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
