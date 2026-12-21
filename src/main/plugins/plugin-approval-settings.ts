import type { GlobalSettings } from '../../shared/global-settings-types'
import {
  pluginApprovalRecordSchema,
  type PluginApprovalSettings,
  type PluginApprovalSubject
} from '../../shared/plugins/plugin-approval'

export type PluginApprovalSubjectKey = `${PluginApprovalSubject['kind']}:${string}`

/** The key a subject's decision is stored under, within its plugin's grant key. */
export function pluginApprovalSubjectKey({
  kind,
  id
}: PluginApprovalSubject): PluginApprovalSubjectKey {
  return `${kind}:${id}`
}

function isSubjectKey(key: string): key is PluginApprovalSubjectKey {
  return key.startsWith('agent:') || key.startsWith('view:')
}

/** Reads back stored decisions, dropping anything malformed. */
export function normalizePluginApprovals(value: unknown): PluginApprovalSettings {
  const approvals: PluginApprovalSettings = {}
  for (const [grantKey, subjects] of Object.entries(value ?? {})) {
    const records: PluginApprovalSettings[string] = {}
    for (const [key, entry] of Object.entries(subjects ?? {})) {
      const record = pluginApprovalRecordSchema.safeParse(entry)
      if (record.success && isSubjectKey(key)) {
        records[key] = record.data
      }
    }
    approvals[grantKey] = records
  }
  return approvals
}

/** The settings a removed install leaves behind, so a reinstall starts unapproved. */
export function removePluginApprovalSettings(
  settings: GlobalSettings,
  pluginKey: string
): Pick<GlobalSettings, 'pluginApprovals' | 'chatViewByAgent' | 'pluginViewsOff'> {
  const ownView = `${pluginKey}/`
  const { [pluginKey]: _removed, ...pluginApprovals } = settings.pluginApprovals ?? {}
  return {
    pluginApprovals,
    chatViewByAgent: Object.fromEntries(
      Object.entries(settings.chatViewByAgent ?? {}).filter(([, view]) => !view.startsWith(ownView))
    ),
    pluginViewsOff: Object.fromEntries(
      Object.entries(settings.pluginViewsOff ?? {}).filter(([view]) => !view.startsWith(ownView))
    )
  }
}
