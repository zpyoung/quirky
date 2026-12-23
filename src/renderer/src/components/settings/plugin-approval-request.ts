import { create } from 'zustand'
import type { PluginApprovalDecision } from '../../../../shared/plugins/plugin-approval'

export type PluginApprovalTarget = Pick<PluginApprovalDecision, 'pluginKey' | 'subject'>

/** An approval asked for outside Settings, held until the Plugins pane is there to show it. */
export const usePluginApprovalRequest = create<{
  request: PluginApprovalTarget | null
  consentPluginKey: string | null
}>(() => ({
  request: null,
  consentPluginKey: null
}))
