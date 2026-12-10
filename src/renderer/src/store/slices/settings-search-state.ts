export type SettingsSearchState = {
  settingsSearchInputQuery: string
  settingsSearchQuery: string
  setSettingsSearchQuery: (q: string) => void
}

export function createSettingsSearchState(
  set: (state: Partial<SettingsSearchState>) => void
): SettingsSearchState {
  return {
    settingsSearchInputQuery: '',
    settingsSearchQuery: '',
    setSettingsSearchQuery: (q) =>
      set(
        q.trim() === ''
          ? { settingsSearchInputQuery: q, settingsSearchQuery: '' }
          : { settingsSearchInputQuery: q }
      )
  }
}
