import { useTranslation } from 'react-i18next'
import { translate } from '@/i18n/i18n'
import { getUiLanguageChoiceLabel, UI_LANGUAGE_CHOICES } from '@/i18n/supported-languages'
import { usePluginLanguagePacks } from '@/store/plugin-language-packs'
import type { UiLanguage } from '../../../../shared/ui-language'
import { SettingsSearchableSelect } from './SettingsSearchableSelect'

export function SettingsLanguagePicker({
  label,
  value,
  onChange
}: {
  label: string
  value: UiLanguage
  onChange: (value: UiLanguage) => void
}): React.JSX.Element {
  useTranslation()
  const packs = usePluginLanguagePacks()
  const options: { value: UiLanguage; label: string; disabled?: boolean }[] = [
    ...UI_LANGUAGE_CHOICES.map((choice) => ({
      value: choice.value,
      label: getUiLanguageChoiceLabel(choice, translate)
    })),
    ...packs.map((pack) => ({ value: pack.id, label: `${pack.locale} — ${pack.pluginKey}` }))
  ]
  if (!options.some((option) => option.value === value)) {
    options.push({
      value,
      label: translate(
        'auto.components.settings.SettingsHostScopePicker.unavailable',
        '{{value0}} (unavailable)',
        { value0: value }
      ),
      disabled: true
    })
  }
  return (
    <SettingsSearchableSelect
      ariaLabel={label}
      value={value}
      groups={[{ key: 'ui-languages', options }]}
      searchPlaceholder={translate(
        'auto.components.settings.SettingsSearchableSelect.searchLanguages',
        'Search languages…'
      )}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next && !candidate.disabled)
        if (option) {
          onChange(option.value)
        }
      }}
    />
  )
}
