import * as z from 'zod'
import type { GlobalSettings } from './global-settings-types'
import { GIT_DIFF_LEGACY_ENCODINGS } from './git-diff-legacy-encoding'

/** Settings a host reads for its own work, so Settings edits them on the host its picker names. */
const HostOwnedSettingsSchema = z.object({
  branchPrefix: z.enum(['git-username', 'custom', 'none']),
  branchPrefixCustom: z.string(),
  gitDiffLegacyEncoding: z.enum(GIT_DIFF_LEGACY_ENCODINGS),
  nestWorkspaces: z.boolean(),
  refreshLocalBaseRefOnWorktreeCreate: z.boolean(),
  nativeChatInheritShellEnvironment: z.boolean(),
  // names are filtered when a chat starts (normalizeNativeChatShellEnvironmentVariables)
  nativeChatShellEnvironmentVariables: z.array(z.string())
} satisfies { [K in keyof GlobalSettings]?: z.ZodType<NonNullable<GlobalSettings[K]>> })

export type HostOwnedSettings = z.output<typeof HostOwnedSettingsSchema>
export type HostOwnedSettingKey = keyof HostOwnedSettings

/** What a setting means when a host's saved copy is absent, so reads and edits start from one value. */
const HOST_OWNED_SETTING_FALLBACKS: HostOwnedSettings = {
  branchPrefix: 'git-username',
  branchPrefixCustom: '',
  gitDiffLegacyEncoding: 'off',
  nestWorkspaces: true,
  refreshLocalBaseRefOnWorktreeCreate: false,
  nativeChatInheritShellEnvironment: true,
  nativeChatShellEnvironmentVariables: []
}

export const HOST_OWNED_SETTING_KEYS = HostOwnedSettingsSchema.keyof().options

/** The zod shape `settings.update` accepts for host-owned keys, every one optional. */
export const HostOwnedSettingsUpdateFields = HostOwnedSettingsSchema.partial().shape

/** A host's value for each key, with the fallback standing in for one it has never saved. */
export function projectHostOwnedSettings(
  settings: Partial<Record<HostOwnedSettingKey, unknown>> | undefined
): HostOwnedSettings {
  const projected = { ...HOST_OWNED_SETTING_FALLBACKS }
  for (const key of HOST_OWNED_SETTING_KEYS) {
    const parsed = HostOwnedSettingsSchema.shape[key].safeParse(settings?.[key])
    if (parsed.success) {
      Object.assign(projected, { [key]: parsed.data })
    }
  }
  return projected
}

/** Whether a settings.get reply carries every host-owned key; an older host omits them. */
export function hostReportsAllOwnedSettings(reply: Record<string, unknown>): boolean {
  return HOST_OWNED_SETTING_KEYS.every((key) => key === 'gitDiffLegacyEncoding' || key in reply)
}
