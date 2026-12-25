import { useState } from 'react'
import type {
  PluginApprovalDecision,
  PluginApprovalRow
} from '../../../../shared/plugins/plugin-approval'
import { translate } from '@/i18n/i18n'
import { pluginApprovalErrorMessage } from './plugin-approval-presentation'
import { isSamePluginApproval } from './plugin-approval-state'
import { usePluginStopChatsConfirm } from './plugin-stop-chats-confirm'

export type PluginApprovalChoice = Pick<
  PluginApprovalDecision,
  'modules' | 'allowUntested' | 'cards'
>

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
  const { stopThenRun, stopDialog } = usePluginStopChatsConfirm()

  const decide = async (
    decision: PluginApprovalDecision['decision'],
    choice: PluginApprovalChoice = {}
  ): Promise<void> => {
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
    const send = (stop: { stopRunning?: true }) =>
      window.api.plugins.decideApproval({
        pluginKey,
        subject,
        reviewedFingerprint: fingerprint,
        decision,
        ...choice,
        ...stop
      })
    try {
      const withdraws =
        decision === 'decline' &&
        subject.kind === 'agent' &&
        (row.state === 'approved' || row.state === 'changed')
      if (withdraws) {
        const label = translate(
          'auto.components.settings.PluginStopChatsDialog.stopAndDisallow',
          'Stop and disallow'
        )
        if (!(await stopThenRun({ pluginKey, agentId: subject.id }, label, send))) {
          return
        }
      } else {
        await send({})
      }
      if (decision === 'approve') {
        onApproved()
      } else {
        // Declining doesn't change the plugin list, so nothing else reads the rows again.
        void reload()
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

  return { row, gone, busy, error, decide, stopDialog }
}
