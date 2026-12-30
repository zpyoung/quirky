import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { SettingsLanguagePicker } from '@/components/settings/SettingsLanguagePicker'
import { usePluginLanguagePackStore } from '@/store/plugin-language-packs'
import catalog from '../../../resources/plugins/launch/zpyoung.quirky-portuguese/locales/pt-BR.json'
import manifest from '../../../resources/plugins/launch/zpyoung.quirky-portuguese/quirky-plugin.json'
import {
  pluginLanguageResourceId,
  type PluginLanguagePackRegistration
} from '../../../src/shared/plugins/plugin-language-pack-artifact'
import type { UiLanguage } from '../../../src/shared/ui-language'

const pluginKey = `${manifest.publisher}.${manifest.id}`
const locale = manifest.contributes.languagePacks[0].locale
const languageId: `plugin:${string}` = `plugin:${pluginKey}/${locale}`
const pack: PluginLanguagePackRegistration = {
  id: languageId,
  resourceLanguage: pluginLanguageResourceId(languageId),
  pluginKey,
  locale,
  catalog
}
const packLabel = `${locale} — ${pluginKey}`

function LanguagePicker({ unavailable = false }: { unavailable?: boolean }) {
  const [language, setLanguage] = useState<UiLanguage>(unavailable ? languageId : 'en')
  return (
    <div className="flex min-h-64 w-full max-w-md items-start justify-end p-4">
      <SettingsLanguagePicker label="Language" value={language} onChange={setLanguage} />
    </div>
  )
}

const meta = {
  title: 'Plugins/Portuguese',
  component: LanguagePicker,
  tags: ['optional'],
  parameters: {
    docs: {
      description: {
        component: `${manifest.name} is an optional language pack. Appearance settings lists it alongside built-in languages and preserves an unavailable saved choice until it is changed.`
      }
    }
  },
  beforeEach: ({ args }) => {
    const { entries, loaded } = usePluginLanguagePackStore.getState()
    usePluginLanguagePackStore.setState({ entries: args.unavailable ? [] : [pack], loaded: true })
    return () => usePluginLanguagePackStore.setState({ entries, loaded })
  }
} satisfies Meta<typeof LanguagePicker>
export default meta

type Story = StoryObj<typeof meta>

export const SelectLanguagePack: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('combobox', { name: 'Language' })
    await userEvent.click(trigger)
    const search = await body.findByRole('combobox', { name: 'Search languages…' })
    await userEvent.type(search, locale)
    await expect(body.getByRole('option', { name: packLabel })).toBeVisible()
    await userEvent.keyboard('{Enter}')
    await expect(trigger).toHaveTextContent(packLabel)
  }
}

export const SavedPackUnavailable: Story = {
  args: { unavailable: true },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('combobox', { name: 'Language' })
    await expect(trigger).toHaveTextContent('(unavailable)')
    await userEvent.click(trigger)
    const option = await body.findByRole('option', { name: `${languageId} (unavailable)` })
    await expect(option).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(body.getByRole('option', { name: /^English/ }))
    await expect(trigger).toHaveTextContent('English')
  }
}
