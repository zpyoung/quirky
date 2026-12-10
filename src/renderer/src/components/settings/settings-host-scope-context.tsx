import { createContext, useContext } from 'react'
import { LOCAL_SETTINGS_HOST_SCOPE, type SettingsHostScope } from './settings-host-scope'

type SettingsHostScopeContextValue = {
  scope: SettingsHostScope
  /** The picked server's name, or null while Settings is scoped to this computer. */
  hostName: string | null
}

const SettingsHostScopeContext = createContext<SettingsHostScopeContextValue>({
  scope: LOCAL_SETTINGS_HOST_SCOPE,
  hostName: null
})

export const SettingsHostScopeProvider = SettingsHostScopeContext.Provider

/** The host a Settings pane edits, so rows can follow the Settings host picker. */
export function useSettingsHostScope(): SettingsHostScopeContextValue {
  return useContext(SettingsHostScopeContext)
}
