import { isRecord } from '../../shared/agent-status-child-work-value-guards'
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
  return key.startsWith('agent:') || key.startsWith('view:') || key.startsWith('extension:')
}

/** A setting's entries; none when the stored value isn't the object its type declares. */
function storedEntries<T>(setting: Record<string, T>): [string, T][] {
  return isRecord(setting) ? Object.entries(setting) : []
}

/** Reads back stored decisions, dropping anything malformed. */
export function normalizePluginApprovals(value: unknown): PluginApprovalSettings {
  const approvals: PluginApprovalSettings = {}
  for (const [grantKey, subjects] of Object.entries(isRecord(value) ? value : {})) {
    if (!isRecord(subjects)) {
      continue
    }
    const records: PluginApprovalSettings[string] = {}
    for (const [key, entry] of Object.entries(subjects)) {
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
  return {
    pluginApprovals: Object.fromEntries(
      storedEntries(settings.pluginApprovals)
        .filter(([grantKey, subjects]) => grantKey !== pluginKey && isRecord(subjects))
        .map(([grantKey, subjects]) => [
          grantKey,
          Object.fromEntries(
            storedEntries(subjects).filter(([key, record]) => isSubjectKey(key) && isRecord(record))
          )
        ])
    ),
    chatViewByAgent: Object.fromEntries(
      storedEntries(settings.chatViewByAgent).filter(
        ([, view]) =>
          typeof view === 'string' &&
          (view === 'builtin' || view.includes('/')) &&
          !view.startsWith(ownView)
      )
    ),
    pluginViewsOff: Object.fromEntries(
      storedEntries(settings.pluginViewsOff).filter(
        ([view, off]) => isRecord(off) && !view.startsWith(ownView)
      )
    )
  }
}
