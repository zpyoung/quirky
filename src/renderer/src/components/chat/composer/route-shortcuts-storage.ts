import { isRecord } from '../../../../../shared/agent-status-child-work-value-guards'
import type { PickerRoute } from './picker-route'

export type PickerPreset = {
  name: string
  route: PickerRoute
}

export type PickerRouteShortcuts = {
  lastUsed: PickerRoute[]
  presets: PickerPreset[]
}

const KEY_PREFIX = 'quirky.chat.pickerRoutes.v1:'
const MAX_PRESET_NAME_LENGTH = 32

function storageKey(host: string): string {
  return KEY_PREFIX + encodeURIComponent(host)
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function parseRoute(value: unknown): PickerRoute | null {
  if (!isRecord(value)) {
    return null
  }
  const { agent, model, effort } = value
  if (!isNonBlankString(agent) || !isNonBlankString(model)) {
    return null
  }
  if (effort === undefined) {
    return { agent, model }
  }
  if (!isNonBlankString(effort)) {
    return null
  }
  return { agent, model, effort }
}

function parsePreset(value: unknown): PickerPreset | null {
  if (!isRecord(value)) {
    return null
  }
  const { name, route } = value
  if (!isNonBlankString(name)) {
    return null
  }
  const trimmed = name.trim()
  if (trimmed.length > MAX_PRESET_NAME_LENGTH) {
    return null
  }
  const parsedRoute = parseRoute(route)
  return parsedRoute ? { name: trimmed, route: parsedRoute } : null
}

export function loadPickerRouteShortcuts(host: string): PickerRouteShortcuts {
  try {
    const raw = window.localStorage.getItem(storageKey(host))
    if (!raw) {
      return { lastUsed: [], presets: [] }
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return { lastUsed: [], presets: [] }
    }
    const lastUsedByAgent = new Map<string, PickerRoute>()
    if (Array.isArray(parsed.lastUsed)) {
      for (const entry of parsed.lastUsed) {
        const route = parseRoute(entry)
        if (!route) {
          continue
        }
        lastUsedByAgent.delete(route.agent)
        lastUsedByAgent.set(route.agent, route)
      }
    }
    const presetsByName = new Map<string, PickerPreset>()
    if (Array.isArray(parsed.presets)) {
      for (const entry of parsed.presets) {
        const preset = parsePreset(entry)
        if (!preset) {
          continue
        }
        const folded = preset.name.toLowerCase()
        presetsByName.delete(folded)
        presetsByName.set(folded, preset)
      }
    }
    return { lastUsed: [...lastUsedByAgent.values()], presets: [...presetsByName.values()] }
  } catch {
    return { lastUsed: [], presets: [] }
  }
}

export function savePickerRouteShortcuts(host: string, shortcuts: PickerRouteShortcuts): boolean {
  try {
    window.localStorage.setItem(storageKey(host), JSON.stringify({ version: 1, ...shortcuts }))
    return true
  } catch {
    return false
  }
}

export function rememberPickerRoute(host: string, route: PickerRoute): void {
  if (!isNonBlankString(route.agent) || !isNonBlankString(route.model)) {
    return
  }
  const current = loadPickerRouteShortcuts(host)
  savePickerRouteShortcuts(host, {
    lastUsed: [...current.lastUsed.filter((entry) => entry.agent !== route.agent), route],
    presets: current.presets
  })
}
