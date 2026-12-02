import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The Codex plugins switched on in `<codexHome>/config.toml`, keyed `<plugin>@<marketplace>`.
 * A missing or unparsable file enables none, and this never rejects.
 */
export async function readEnabledCodexPlugins(codexHome: string): Promise<Set<string>> {
  const enabled = new Set<string>()
  try {
    const content = await readFile(join(codexHome, 'config.toml'), 'utf8')
    const plugins = parseToml(content.replace(/^﻿/, '')).plugins
    if (isRecord(plugins)) {
      for (const [pluginId, settings] of Object.entries(plugins)) {
        if (isRecord(settings) && settings.enabled === true) {
          enabled.add(pluginId)
        }
      }
    }
  } catch {
    return new Set()
  }
  return enabled
}
