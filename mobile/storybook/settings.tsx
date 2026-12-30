import { useState } from 'react'
import SettingsMenuScreen from '../src/settings/settings-menu-screen'
import Diagnostics from './diagnostics'
import Preferences from './preferences'

const menuDestinations: Readonly<Record<string, string>> = {
  '/appearance-settings': 'appearance-system',
  '/terminal-settings': 'terminal-unpaired',
  '/voice-settings': 'voice-disconnected',
  '/notifications': 'notifications-disabled',
  '/native-chat-settings': 'chat-ui-disabled',
  '/browser-settings': 'browser-desktop',
  '/troubleshoot': 'troubleshoot',
  '/about': 'about'
}

function SettingsScene({ state }: { state: string }) {
  const [page, setPage] = useState(state)
  const onBack = () => setPage('menu')
  if (page === 'menu') {
    return (
      <SettingsMenuScreen
        push={(route) => {
          const destination = menuDestinations[route]
          if (destination) {
            setPage(destination)
          }
        }}
        onBack={onBack}
        openExternal={async () => undefined}
      />
    )
  }
  if (page === 'troubleshoot') {
    return <Diagnostics state="troubleshoot" onBack={onBack} />
  }
  return <Preferences key={page} state={page} onBack={onBack} />
}

export default function Settings({ state }: { state: string }) {
  return <SettingsScene key={state} state={state} />
}
