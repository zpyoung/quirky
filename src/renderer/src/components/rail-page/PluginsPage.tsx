import { PluginsSettingsSection } from '@/components/settings/PluginsSettingsSection'
import { getPluginsSectionPresentation } from '@/components/settings/plugins-search'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { RailPage, RailPageHeader, RailPageLoading } from './RailPage'
import { useRailPageEscape } from './use-rail-page-escape'

export default function PluginsPage({ onClose }: { onClose: () => void }): React.JSX.Element {
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettingsOrThrow)
  useRailPageEscape(onClose)

  if (!settings) {
    return (
      <RailPage role="main">
        <RailPageHeader title={getPluginsSectionPresentation().title} />
        <RailPageLoading
          label={translate(
            'auto.components.settings.PluginsSettingsSection.loading',
            'Loading plugins…'
          )}
        />
      </RailPage>
    )
  }
  return (
    <PluginsSettingsSection mounted settings={settings} updateSettings={updateSettings} railPage />
  )
}
