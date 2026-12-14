import { z } from 'zod'
import { projectGrants } from '../../shared/plugins/project-catalog'

function devices(): Record<string, Record<string, string[]>> {
  try {
    return z
      .record(z.string(), z.record(z.string(), projectGrants))
      .parse(JSON.parse(process.env.QUIRKY_PLUGIN_DEVICE_SCOPES ?? '{}'))
  } catch {
    return {}
  }
}

export function deviceGrants(subject: string, pluginKey: string) {
  return devices()[subject]?.[pluginKey] ?? []
}

export function alertAudience(pluginKey: string, projectKey: string, check: () => void) {
  const recipients = new Set(
    Object.entries(devices())
      .filter(([, grants]) => grants[pluginKey]?.includes(projectKey))
      .map(([device]) => device)
  )
  return (device: string) => {
    if (!recipients.has(device)) {
      return false
    }
    try {
      check()
      return deviceGrants(device, pluginKey).includes(projectKey)
    } catch {
      return false
    }
  }
}
