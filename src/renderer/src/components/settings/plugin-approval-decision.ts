import { useState } from 'react'
import type {
  PluginApprovalDecision,
  PluginApprovalRow
} from '../../../../shared/plugins/plugin-approval'
import { pluginApprovalErrorMessage } from './plugin-approval-presentation'
import { isSamePluginApproval } from './plugin-approval-state'

export type PluginApprovalDialogProps = {
  row: PluginApprovalRow
  reload: () => Promise<PluginApprovalRow[] | null>
  onClose: () => void
  onApproved: () => void
}

/** Holds the row exactly as it was reviewed; only a refused decision swaps in the current one. */
export function usePluginApprovalDecision({
  row: openedRow,
  reload,
  onClose,
  onApproved
}: PluginApprovalDialogProps) {
  const [row, setRow] = useState(openedRow)
  const [gone, setGone] = useState(false)
  const [busy, setBusy] = useState<PluginApprovalDecision['decision'] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const decide = async (decision: PluginApprovalDecision['decision']): Promise<void> => {
    if (busy) {
      return
    }
    const { pluginKey, subject, fingerprint } = row
    if (fingerprint === null) {
      // Why: there is nothing to store a decision against.
      onClose()
      return
    }
    setBusy(decision)
    setError(null)
    try {
      await window.api.plugins.decideApproval({
        pluginKey,
        subject,
        reviewedFingerprint: fingerprint,
        decision
      })
      if (decision === 'approve') {
        onApproved()
      } else {
        onClose()
      }
    } catch (cause) {
      console.warn('[plugins] approval decision failed:', cause)
      const rows = await reload()
      const current = rows?.find((entry) => isSamePluginApproval(entry, row))
      if (current) {
        setRow(current)
      }
      const missing = rows !== null && !current
      setGone(missing)
      setError(pluginApprovalErrorMessage(cause, missing))
    } finally {
      setBusy(null)
    }
  }

  return { row, gone, busy, error, decide }
}
