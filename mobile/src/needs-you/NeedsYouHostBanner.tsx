import { Text, View } from 'react-native'
import { needsYouStyles as styles } from './needs-you-styles'
import type { NeedsYouHostBanner as HostBannerModel } from './needs-you-view'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/**
 * A line naming a host the list cannot fully show: no contact (its items are hidden and uncounted)
 * or an older Quirky without the ledger (only its pending asks show).
 */
export function NeedsYouHostBanner({ banner }: { banner: HostBannerModel }) {
  useMobileColorScheme()
  const noContact = banner.tone === 'no-contact'
  return (
    <View
      testID="needs-you-host-banner"
      style={[styles.banner, noContact && styles.bannerNoContact]}
      accessibilityRole={noContact ? 'alert' : undefined}
    >
      <Text style={styles.bannerText}>{banner.message}</Text>
    </View>
  )
}
