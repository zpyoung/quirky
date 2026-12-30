import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { Check } from 'lucide-react-native'
import { SettingsScreenHeader } from './SettingsScreenHeader'
import { settingsScreenStyles } from './settings-screen-styles'
import { BUILT_IN_APP_THEMES } from '../../../src/shared/built-in-app-themes'
import { GRAPHITE_APP_THEME } from '../../../src/shared/app-theme-settings'
import { colors, spacing, type MobileColorScheme } from '../theme/mobile-theme'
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

function RadioRow({
  separated,
  label,
  selected,
  onPress
}: {
  separated: boolean
  label: string
  selected: boolean
  onPress: () => void
}) {
  useMobileColorScheme()
  return (
    <View>
      {separated && <View style={styles.separator} />}
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked: selected }}
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        onPress={onPress}
      >
        <Text style={styles.rowLabel}>{label}</Text>
        {selected && <Check size={18} color={colors.textPrimary} />}
      </Pressable>
    </View>
  )
}

export default function AppearanceSettingsScreen() {
  const scheme = useMobileColorScheme()
  const router = useRouter()
  const preference = useMobileAppearancePreference()
  const language = useMobileLanguagePreference()
  const appTheme = useMobileAppTheme(scheme)
  return (
    <AppearanceSettingsView
      scheme={scheme}
      preference={preference}
      language={language}
      appTheme={appTheme}
      onBack={() => router.back()}
      onAppearanceChange={(value) => void setMobileAppearancePreference(value).catch(() => {})}
      onAppThemeChange={(id) => void setMobileAppTheme(scheme, id).catch(() => {})}
      onLanguageChange={(value) => void setMobileLanguagePreference(value).catch(() => {})}
    />
  )
}

export function AppearanceSettingsView({
  scheme,
  preference,
  language,
  appTheme,
  onBack,
  onAppearanceChange,
  onAppThemeChange,
  onLanguageChange
}: {
  scheme: MobileColorScheme
  preference: MobileAppearancePreference
  language: BuiltInUiLanguage
  appTheme: string
  onBack: () => void
  onAppearanceChange: (value: MobileAppearancePreference) => void
  onAppThemeChange: (id: string) => void
  onLanguageChange: (value: BuiltInUiLanguage) => void
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const t = useMobileTranslation()
  const palettes = [
    { id: GRAPHITE_APP_THEME, label: 'Graphite' },
    ...BUILT_IN_APP_THEMES.filter((theme) => theme.mode === scheme)
  ]
  const selectedPalette = palettes.some(({ id }) => id === appTheme) ? appTheme : GRAPHITE_APP_THEME

  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <SettingsScreenHeader
        title={t('settings.appearance.title', 'Appearance')}
        backLabel={t('common.back', 'Back')}
        onBack={onBack}
      />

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
          {APPEARANCE_OPTIONS.map(({ value, label }, index) => (
            <RadioRow
              key={value}
              separated={index > 0}
              label={t(`settings.appearance.theme.${value}`, label)}
              selected={preference === value}
              onPress={() => onAppearanceChange(value)}
            />
          ))}
        </View>
        <Text style={[styles.groupHeading, styles.additionalGroupHeading]}>
          {scheme === 'dark' ? 'Dark theme' : 'Light theme'}
        </Text>
        <View style={[styles.section, styles.sectionTopGap]} accessibilityRole="radiogroup">
          {palettes.map(({ id, label }, index) => (
            <RadioRow
              key={id}
              separated={index > 0}
              label={label}
              selected={selectedPalette === id}
              onPress={() => onAppThemeChange(id)}
            />
          ))}
        </View>
        <Text style={[styles.groupHeading, styles.additionalGroupHeading]}>
          {t('settings.appearance.language.heading', 'Display language')}
        </Text>
        <View style={[styles.section, styles.sectionTopGap]} accessibilityRole="radiogroup">
          {DISPLAY_LANGUAGES.map(({ value, label }, index) => (
            <RadioRow
              key={value}
              separated={index > 0}
              label={value === 'system' ? t('settings.appearance.theme.system', label) : label}
              selected={language === value}
              onPress={() => onLanguageChange(value)}
            />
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
  ...settingsScreenStyles(),
  additionalGroupHeading: { marginTop: spacing.lg },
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
  }
}))
