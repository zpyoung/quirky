import { useEffect } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, subscribeMirroredKey } from '../storage/mirrored-storage-keys'
import { useSerializedStoredState } from '../storage/use-serialized-stored-state'
import { TERMINAL_ACCESSORY_KEYS } from './terminal-accessory-keys'

const STORAGE_KEY = 'quirky:terminal-toolbar-layout'
export const DEFAULT_TOOLBAR_IDS = [
  'ctrl',
  'escape',
  'tab',
  'dpad',
  'shortcuts',
  'paste',
  'history',
  'viewport'
] as const
export const TOOLBAR_ACTION_LABELS: Record<string, string> = {
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  dpad: 'D-pad',
  shortcuts: 'Shortcuts',
  paste: 'Paste from clipboard',
  history: 'History',
  viewport: 'Terminal display mode'
}
const builtInIds = new Set([
  ...Object.keys(TOOLBAR_ACTION_LABELS),
  ...TERMINAL_ACCESSORY_KEYS.map((key) => key.id)
])

type ToolbarLayout = { ids: readonly string[]; agentKeys: boolean }
const DEFAULT_LAYOUT: ToolbarLayout = { ids: DEFAULT_TOOLBAR_IDS, agentKeys: true }

function parseLayout(raw: string | null): ToolbarLayout {
  try {
    const value: unknown = JSON.parse(raw ?? 'null')
    if (value && typeof value === 'object' && 'ids' in value && Array.isArray(value.ids)) {
      return {
        ids: [
          ...new Set(
            value.ids.filter(
              (id): id is string =>
                typeof id === 'string' && (builtInIds.has(id) || id.startsWith('custom:'))
            )
          )
        ],
        agentKeys: !('agentKeys' in value) || value.agentKeys !== false
      }
    }
  } catch {}
  return DEFAULT_LAYOUT
}

async function loadToolbarLayout(): Promise<ToolbarLayout> {
  return parseLayout(await AsyncStorage.getItem(STORAGE_KEY).catch(() => null))
}

async function saveToolbarLayout(layout: ToolbarLayout): Promise<void> {
  await persistMirrored(STORAGE_KEY, JSON.stringify(layout))
}

export function useTerminalToolbarLayout() {
  const state = useSerializedStoredState(DEFAULT_LAYOUT, loadToolbarLayout, saveToolbarLayout)
  const { refresh, adoptStored } = state
  useEffect(() => {
    const unsubscribe = subscribeMirroredKey(STORAGE_KEY, (raw) => adoptStored(parseLayout(raw)))
    refresh()
    return unsubscribe
  }, [refresh, adoptStored])
  return state
}
