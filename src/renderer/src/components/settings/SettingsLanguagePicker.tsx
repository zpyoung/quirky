import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import { getUiLanguageChoiceLabel, UI_LANGUAGE_CHOICES } from '@/i18n/supported-languages'
import { usePluginLanguagePacks } from '@/store/plugin-language-packs'
import type { UiLanguage } from '../../../../shared/ui-language'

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
  const [open, setOpen] = useState(false)
  const options = [
    ...UI_LANGUAGE_CHOICES.map((choice) => ({
      value: choice.value,
      label: getUiLanguageChoiceLabel(choice, translate)
    })),
    ...packs.map((pack) => ({ value: pack.id, label: `${pack.locale} — ${pack.pluginKey}` }))
  ]
  const selected = options.find((option) => option.value === value)
  const search = translate(
    'auto.components.settings.SettingsLanguagePicker.search',
    'Search languages…'
  )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          className="w-56 justify-between"
        >
          <span className="truncate">
            {selected?.label ??
              translate(
                'auto.components.settings.SettingsHostScopePicker.unavailable',
                '{{value0}} (unavailable)',
                { value0: value }
              )}
          </span>
          <ChevronDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56">
        <Command density="menu" label={search}>
          <CommandInput placeholder={search} />
          <CommandList>
            <CommandEmpty>
              {translate(
                'auto.components.settings.SettingsLanguagePicker.empty',
                'No languages match.'
              )}
            </CommandEmpty>
            {options.map((option) => (
              <CommandItem
                key={option.value}
                value={option.value}
                keywords={[option.label]}
                selection="palette"
                onSelect={() => {
                  setOpen(false)
                  if (option.value !== value) {
                    onChange(option.value)
                  }
                }}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.value === value ? <Check className="size-3.5 shrink-0" /> : null}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
