import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import { localModuleServiceDescriptor } from '../../../shared/local-modules/services'
import { isLegacyTerminalDefaultSetting } from '../../persistence/applying-settings/terminal-settings-migrations'
import { sharedWorkerRouter } from '../worker-router'
import type { ServiceDefinition } from '../service-router'

const SettingsRecordSchema = z.record(z.string(), z.unknown())

const ImportSettingsFillInputSchema = z.object({
  imported: SettingsRecordSchema,
  current: SettingsRecordSchema,
  defaults: SettingsRecordSchema
})

const ImportSettingsFillResultSchema = z.object({ fill: SettingsRecordSchema })

export type ImportSettingsFillInput = z.infer<typeof ImportSettingsFillInputSchema>
export type ImportSettingsFillResult = z.infer<typeof ImportSettingsFillResultSchema>

// linked accounts are merged by id elsewhere, never filled in by value
const ACCOUNT_KEYS: ReadonlySet<string> = new Set(['claudeManagedAccounts', 'codexManagedAccounts'])

/**
 * Picks the imported settings that may be written: only keys whose current value is still the
 * default, skipping linked accounts and values that are the pre-graphite terminal defaults.
 * The caller owns the settings write and its undo.
 */
export function selectImportedSettingsInstalled(
  input: ImportSettingsFillInput
): ImportSettingsFillResult {
  const fill: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input.imported)) {
    // SAFETY: the legacy table only looks the key up by name
    const settingKey = key as keyof GlobalSettings
    if (
      !ACCOUNT_KEYS.has(key) &&
      !isLegacyTerminalDefaultSetting(settingKey, value) &&
      isDeepStrictEqual(input.current[key], input.defaults[key])
    ) {
      fill[key] = value
    }
  }
  return { fill }
}

/**
 * True when a service answer names exactly the keys, with the imported values, that the installed
 * rules would write, so it can neither drop a persisted field nor overwrite a user's choice.
 */
export function isAcceptableImportSettingsFill(
  input: ImportSettingsFillInput,
  result: ImportSettingsFillResult
): boolean {
  return isDeepStrictEqual(result.fill, selectImportedSettingsInstalled(input).fill)
}

export const importSettingsFillService: ServiceDefinition<
  ImportSettingsFillInput,
  ImportSettingsFillResult
> = {
  descriptor: localModuleServiceDescriptor('persistence.import-settings-fill.v1'),
  input: ImportSettingsFillInputSchema,
  output: ImportSettingsFillResultSchema,
  outputLabel: 'imported settings fill',
  installed: selectImportedSettingsInstalled
}

/** Selects on the active worker, or the installed selection when none is staged. */
export function routeImportSettingsFill(
  input: ImportSettingsFillInput
): ImportSettingsFillResult | Promise<ImportSettingsFillResult> {
  return sharedWorkerRouter().route(importSettingsFillService, input)
}

/**
 * Selects on the active worker. A failed answer, or one that adds or drops a key, falls back
 * once to the installed selection.
 */
export async function selectImportedSettingsRouted(
  input: ImportSettingsFillInput
): Promise<ImportSettingsFillResult> {
  try {
    const result = await routeImportSettingsFill(input)
    if (isAcceptableImportSettingsFill(input, result)) {
      return result
    }
  } catch {
    // the installed selection answers below
  }
  return selectImportedSettingsInstalled(input)
}
