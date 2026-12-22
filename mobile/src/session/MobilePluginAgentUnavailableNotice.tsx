import { StyleSheet, Text, View } from 'react-native'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobilePluginAgentUnavailable } from './mobile-plugin-agent-unavailable'

/** Why Send is off for a plugin's agent, with the plugin's install command where it has one. */
export function MobilePluginAgentUnavailableNotice({
  unavailable
}: {
  unavailable: MobilePluginAgentUnavailable
}): React.JSX.Element {
  useMobileColorScheme()
  const t = useMobileTranslation()
  return (
    <View style={styles.notice}>
      <Text style={styles.reason}>{unavailable.reason}</Text>
      {unavailable.remedy ? <Text style={styles.reason}>{unavailable.remedy}</Text> : null}
      {unavailable.install ? (
        <>
          <Text selectable={INLINE_TEXT_SELECTION} style={styles.command}>
            {unavailable.install}
          </Text>
          <Text style={styles.hint}>
            {t(
              'session.pluginAgent.installHint',
              "The plugin supplied this command. Quirky doesn't run it for you."
            )}
          </Text>
        </>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  notice: {
    marginHorizontal: 10,
    marginBottom: spacing.sm,
    padding: spacing.md,
    gap: spacing.xs,
    borderRadius: radii.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    backgroundColor: colors.bgPanel
  },
  reason: { color: colors.textPrimary, fontSize: typography.metaSize + 1, lineHeight: 18 },
  command: {
    color: colors.textPrimary,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize + 1
  },
  hint: { color: colors.textSecondary, fontSize: typography.metaSize, lineHeight: 16 }
}))
