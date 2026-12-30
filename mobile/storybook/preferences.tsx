import { useLayoutEffect, useMemo, useState } from 'react'
import { builtInAppThemePalette } from '../../src/shared/app-theme-palette'
import { GRAPHITE_APP_THEME } from '../../src/shared/app-theme-settings'
import type { BuiltInUiLanguage } from '../../src/shared/ui-language'
import appConfig from '../app.json'
import type { MobileSpeechSetup } from '../src/dictation/mobile-dictation-setup'
import { getMobileUiLocale, setMobileUiLocale } from '../src/i18n/mobile-i18n'
import { NotificationDeliverySection } from '../src/notifications/NotificationDeliverySection'
import { DEFAULT_NOTIFICATION_DELIVERY } from '../src/notifications/notification-delivery-preferences'
import AboutScreen from '../src/settings/about-screen'
import { AppearanceSettingsView } from '../src/settings/appearance-settings-screen'
import { BrowserSettingsView } from '../src/settings/browser-settings-screen'
import { ChatSettingsView } from '../src/settings/native-chat-settings-screen'
import { NotificationsSettingsView } from '../src/settings/notification-settings-screen'
import { VoiceSettingsView } from '../src/settings/voice-settings-view'
import type { VoiceSettingsOperations } from '../src/settings/voice-settings-operations'
import type { MobileTerminalLinkOpenMode } from '../src/storage/preferences'
import type { MobileSessionView } from '../src/storage/session-view-preferences'
import { DEFAULT_TERMINAL_FONT_STYLE } from '../src/terminal/terminal-display-options'
import { TerminalSettingsView } from '../src/terminal/terminal-settings-view'
import type { MobileAppearancePreference } from '../src/theme/mobile-appearance'
import { applyMobileColorScheme, getMobileColorScheme } from '../src/theme/mobile-theme'

type SceneProps = { state: string; onBack: () => void }

function Appearance({ state, onBack }: SceneProps) {
  const [systemScheme] = useState(getMobileColorScheme)
  const [systemLocale] = useState(getMobileUiLocale)
  const [preference, setPreference] = useState<MobileAppearancePreference>(
    state === 'appearance-light' ? 'light' : 'system'
  )
  const [language, setLanguage] = useState<BuiltInUiLanguage>('system')
  const [palettes, setPalettes] = useState({ dark: GRAPHITE_APP_THEME, light: GRAPHITE_APP_THEME })
  const scheme = preference === 'system' ? systemScheme : preference
  const appTheme = palettes[scheme]
  // These theme and locale stores belong to the story iframe, not device preferences.
  useLayoutEffect(() => {
    const palette = builtInAppThemePalette(appTheme, scheme)
    applyMobileColorScheme(scheme, palette ? { id: appTheme, palette } : undefined)
  }, [appTheme, scheme])
  useLayoutEffect(() => {
    setMobileUiLocale(language === 'system' ? systemLocale : language)
  }, [language, systemLocale])
  useLayoutEffect(
    () => () => {
      applyMobileColorScheme(systemScheme)
      setMobileUiLocale(systemLocale)
    },
    [systemLocale, systemScheme]
  )
  return (
    <AppearanceSettingsView
      scheme={scheme}
      preference={preference}
      language={language}
      appTheme={appTheme}
      onBack={onBack}
      onAppearanceChange={setPreference}
      onAppThemeChange={(id) => setPalettes((current) => ({ ...current, [scheme]: id }))}
      onLanguageChange={setLanguage}
    />
  )
}

function Terminal({ state, onBack }: SceneProps) {
  const paired = state === 'terminal-paired'
  const [textScale, selectTextScale] = useState(1)
  const [font, selectFont] = useState(DEFAULT_TERMINAL_FONT_STYLE)
  const [restoreDelayMs, setRestoreDelay] = useState<number | null>(300_000)
  return (
    <TerminalSettingsView
      hosts={paired ? [{ id: 'studio', name: 'Studio Mac', connected: true, restoreDelayMs }] : []}
      textScale={textScale}
      font={font}
      onBack={onBack}
      selectTextScale={selectTextScale}
      selectFont={selectFont}
      selectRestoreDelay={(_host, delay) => setRestoreDelay(delay)}
    />
  )
}

function voiceOperations(loadError: boolean): VoiceSettingsOperations {
  let setup: MobileSpeechSetup = {
    enabled: true,
    selectedModelId: 'small',
    dictationMode: 'toggle',
    dictationHoldToRecord: true,
    removeFillerWords: true,
    stopAfterSilenceSeconds: 60,
    dictationTerms: undefined,
    models: [
      {
        id: 'small',
        label: 'Whisper Small',
        provider: 'local',
        status: 'ready',
        sizeBytes: 488_000_000,
        progress: null
      },
      {
        id: 'base',
        label: 'Whisper Base',
        provider: 'local',
        status: 'not-downloaded',
        sizeBytes: 142_000_000,
        progress: null
      }
    ]
  }
  return {
    async load() {
      if (loadError) {
        throw new Error('Could not load voice settings from Studio Mac.')
      }
      return setup
    },
    async configure({ modelId, ...changes }) {
      setup = { ...setup, ...changes, selectedModelId: modelId ?? setup.selectedModelId }
      return setup
    },
    async download(id) {
      setup = {
        ...setup,
        models: setup.models.map((model) =>
          model.id === id ? { ...model, status: 'ready' } : model
        )
      }
    },
    async delete(id) {
      setup = {
        ...setup,
        selectedModelId: setup.selectedModelId === id ? '' : setup.selectedModelId,
        models: setup.models.map((model) =>
          model.id === id ? { ...model, status: 'not-downloaded' } : model
        )
      }
      return setup
    }
  }
}

function Voice({ state, onBack }: SceneProps) {
  const operations = useMemo(
    () => (state === 'voice-disconnected' ? null : voiceOperations(state === 'voice-load-error')),
    [state]
  )
  return <VoiceSettingsView operations={operations} focused onBack={onBack} />
}

function Notifications({ state, onBack }: SceneProps) {
  const [enabled, setEnabled] = useState(state === 'notifications-enabled')
  const [delivery, setDelivery] = useState(DEFAULT_NOTIFICATION_DELIVERY)
  const [error, setError] = useState<string | null>(null)
  return (
    <NotificationsSettingsView
      enabled={enabled}
      notificationsBlocked={state === 'notifications-blocked'}
      error={error}
      onBack={onBack}
      onToggle={setEnabled}
      onOpenSettings={() => setError('Could not open system settings. Try again.')}
    >
      {(canEdit) => (
        <NotificationDeliverySection value={delivery} disabled={!canEdit} onChange={setDelivery} />
      )}
    </NotificationsSettingsView>
  )
}

function ChatUi({ state, onBack }: SceneProps) {
  const [view, setView] = useState<MobileSessionView>(
    state === 'chat-ui-enabled' ? 'chat' : 'terminal'
  )
  return <ChatSettingsView defaultView={view} setDefaultView={setView} onBack={onBack} />
}

function Browser({ state, onBack }: SceneProps) {
  const [linkMode, setLinkMode] = useState<MobileTerminalLinkOpenMode>(
    state === 'browser-phone' ? 'phone-browser' : 'quirky-browser'
  )
  return (
    <BrowserSettingsView linkMode={linkMode} onSelect={setLinkMode} onBack={onBack} error={null} />
  )
}

export default function Preferences({ state, onBack }: SceneProps) {
  switch (state) {
    case 'appearance-system':
    case 'appearance-light':
      return <Appearance state={state} onBack={onBack} />
    case 'terminal-unpaired':
    case 'terminal-paired':
      return <Terminal state={state} onBack={onBack} />
    case 'voice-disconnected':
    case 'voice-configured':
    case 'voice-load-error':
      return <Voice state={state} onBack={onBack} />
    case 'notifications-enabled':
    case 'notifications-disabled':
    case 'notifications-blocked':
      return <Notifications state={state} onBack={onBack} />
    case 'chat-ui-enabled':
    case 'chat-ui-disabled':
      return <ChatUi state={state} onBack={onBack} />
    case 'browser-desktop':
    case 'browser-phone':
      return <Browser state={state} onBack={onBack} />
    case 'about':
      return (
        <AboutScreen
          versionLabel={`v${appConfig.expo.version}`}
          onBack={onBack}
          openExternal={async () => {
            throw new Error('External links are unavailable in Storybook.')
          }}
        />
      )
    default:
      return null
  }
}
