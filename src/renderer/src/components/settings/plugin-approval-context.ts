import { createContext } from 'react'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import type { PluginApprovalTarget } from './plugin-approval-request'

/** What a plugin row needs to show its approvals and open one for review. */
export const PluginApprovalContext = createContext<{
  rows: readonly PluginApprovalRow[]
  open: (target: PluginApprovalTarget) => void
}>({ rows: [], open: () => {} })
