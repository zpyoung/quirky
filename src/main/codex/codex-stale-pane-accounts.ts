import type { GlobalSettings } from '../../shared/global-settings-types'
import { getSelectedCodexAccountIdForTarget } from '../codex-accounts/runtime-selection'
import {
  forgetCodexPaneAccount,
  listRecordedCodexPaneAccounts
} from './codex-pane-account-registry'

export type StaleCodexPane = {
  ptyId: string
  launchAccountId: string | null
  activeAccountId: string | null
}

/**
 * Reports which of the given PTYs still launch Codex as a previously selected
 * account, so the restart prompt survives an app restart the shells outlive.
 * Why only the account: a pane on an older Codex home keeps working, refreshed from ~/.codex.
 */
export function listStaleCodexPanes(args: {
  ptyIds: readonly string[]
  settings: GlobalSettings
}): StaleCodexPane[] {
  const stalePanes: StaleCodexPane[] = []
  const records = listRecordedCodexPaneAccounts(args.ptyIds)
  for (const ptyId of args.ptyIds) {
    const record = records.get(ptyId)
    if (!record) {
      continue
    }
    const activeAccountId = getSelectedCodexAccountIdForTarget(args.settings)
    if (
      record.autoRoutedFromAccountId === activeAccountId &&
      args.settings.codexManagedAccounts.some((account) => account.id === record.accountId)
    ) {
      continue
    }
    if (record.accountId !== activeAccountId) {
      stalePanes.push({ ptyId, launchAccountId: record.accountId, activeAccountId })
    }
  }
  return stalePanes
}

/**
 * Drops the launch record for panes the user chose to keep on the old account.
 *
 * Why: keeping the old account is an answer to the prompt, but the record is
 * what the startup sweep re-raises from — without this the same dismissed pane
 * is prompted again (and has its input blocked again) after every app restart.
 */
export function forgetStaleCodexPanes(ptyIds: readonly string[]): void {
  for (const ptyId of ptyIds) {
    forgetCodexPaneAccount(ptyId)
  }
}
