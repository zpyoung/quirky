import { StyleSheet, Text } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** Marks an agent a plugin added, wherever agents are listed to choose from. */
export function MobilePluginAgentTag(): React.JSX.Element {
  useMobileColorScheme()
  const t = useMobileTranslation()
  return <Text style={styles.tag}>{t('session.pluginAgent.tag', 'plugin')}</Text>
}

const styles = themedStyleSheet(() => ({
  tag: {
    overflow: 'hidden',
    paddingHorizontal: spacing.xs + 2,
    paddingVertical: 1,
    borderRadius: radii.button,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    color: colors.textSecondary,
    fontSize: typography.metaSize
  }
}))
