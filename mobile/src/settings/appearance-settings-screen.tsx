import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { Check, ChevronLeft } from 'lucide-react-native'
import { BUILT_IN_APP_THEMES } from '../../../src/shared/built-in-app-themes'
import { GRAPHITE_APP_THEME } from '../../../src/shared/app-theme-settings'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { BuiltInUiLanguage } from '../../../src/shared/ui-language'
import {
  setMobileLanguagePreference,
  useMobileLanguagePreference
} from '../i18n/mobile-language-preference'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  setMobileAppearancePreference,
  setMobileAppTheme,
  useMobileAppearancePreference,
  useMobileAppTheme,
  type MobileAppearancePreference
} from '../theme/mobile-appearance'

const APPEARANCE_OPTIONS: readonly { value: MobileAppearancePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]

const DISPLAY_LANGUAGES = [
  { value: 'system', label: 'System' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文（简体）' },
  { value: 'ko', label: '한국어' },
  { value: 'ja', label: '日本語' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' }
] as const satisfies readonly { value: BuiltInUiLanguage; label: string }[]

export default function AppearanceSettingsScreen() {
  const scheme = useMobileColorScheme()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const preference = useMobileAppearancePreference()
  const language = useMobileLanguagePreference()
  const t = useMobileTranslation()
  const appTheme = useMobileAppTheme(scheme)
  const palettes = [
    { id: GRAPHITE_APP_THEME, label: 'Graphite' },
    ...BUILT_IN_APP_THEMES.filter((theme) => theme.mode === scheme)
  ]
  const selectedPalette = palettes.some(({ id }) => id === appTheme) ? appTheme : GRAPHITE_APP_THEME

  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <View style={styles.topRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.back', 'Back')}
          style={styles.backButton}
          onPress={() => router.back()}
        >
          <ChevronLeft size={22} color={colors.textSecondary} />
        </Pressable>
        <Text style={styles.heading}>{t('settings.appearance.title', 'Appearance')}</Text>
      </View>

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.lg }}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.groupHeading}>{t('settings.appearance.theme.heading', 'Theme')}</Text>
        <Text style={styles.groupDescription}>
          {t(
            'settings.appearance.theme.description',
            'System follows this device’s light or dark setting.'
          )}
        </Text>
        <View style={[styles.section, styles.sectionTopGap]} accessibilityRole="radiogroup">
          {APPEARANCE_OPTIONS.map(({ value, label }, index) => {
            const selected = preference === value
            return (
              <View key={value}>
                {index > 0 && <View style={styles.separator} />}
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  onPress={() => {
                    void setMobileAppearancePreference(value).catch(() => {})
                  }}
                >
                  <Text style={styles.rowLabel}>
                    {t(`settings.appearance.theme.${value}`, label)}
                  </Text>
                  {selected && <Check size={18} color={colors.textPrimary} />}
                </Pressable>
              </View>
            )
          })}
        </View>
        <Text style={[styles.groupHeading, styles.additionalGroupHeading]}>
          {scheme === 'dark' ? 'Dark theme' : 'Light theme'}
        </Text>
        <View style={[styles.section, styles.sectionTopGap]} accessibilityRole="radiogroup">
          {palettes.map(({ id, label }, index) => (
            <View key={id}>
              {index > 0 && <View style={styles.separator} />}
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: selectedPalette === id }}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                onPress={() => void setMobileAppTheme(scheme, id).catch(() => {})}
              >
                <Text style={styles.rowLabel}>{label}</Text>
                {selectedPalette === id && <Check size={18} color={colors.textPrimary} />}
              </Pressable>
            </View>
          ))}
        </View>
        <Text style={[styles.groupHeading, styles.additionalGroupHeading]}>
          {t('settings.appearance.language.heading', 'Display language')}
        </Text>
        <View style={[styles.section, styles.sectionTopGap]} accessibilityRole="radiogroup">
          {DISPLAY_LANGUAGES.map(({ value, label }, index) => (
            <View key={value}>
              {index > 0 ? <View style={styles.separator} /> : null}
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: language === value }}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                onPress={() => void setMobileLanguagePreference(value).catch(() => {})}
              >
                <Text style={styles.rowLabel}>
                  {value === 'system' ? t('settings.appearance.theme.system', label) : label}
                </Text>
                {language === value ? <Check size={18} color={colors.textPrimary} /> : null}
              </Pressable>
            </View>
          ))}
        </View>
        <Text style={[styles.groupDescription, styles.sectionTopGap]}>
          {t(
            'settings.appearance.language.footer',
            'Permission prompts follow the device language.'
          )}
        </Text>
      </ScrollView>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase,
    paddingHorizontal: spacing.lg
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.sm,
    marginBottom: spacing.lg
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm
  },
  heading: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.textPrimary
  },
  groupHeading: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textMuted,
    letterSpacing: 0.5,
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.xs
  },
  additionalGroupHeading: { marginTop: spacing.lg },
  groupDescription: {
    fontSize: typography.bodySize - 1,
    color: colors.textSecondary,
    lineHeight: 20,
    paddingHorizontal: spacing.xs
  },
  section: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.card,
    overflow: 'hidden'
  },
  sectionTopGap: {
    marginTop: spacing.sm
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: spacing.md + 2
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md + 2
  },
  rowPressed: {
    backgroundColor: colors.bgRaised
  },
  rowLabel: {
    fontSize: typography.bodySize,
    fontWeight: '500',
    color: colors.textPrimary
  }
}))
