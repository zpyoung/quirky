export type CodexPaneHomeRoute = 'real-home' | 'shared-home' | 'account-home'

export type CodexPaneAccountRecord = {
  /** The selection lane this pane launched from: 'host', or 'wsl:<distro>' in older records. */
  selectionKey: string
  /** Managed account id, or null for the system-default account. */
  accountId: string | null
  /** Absent only on records written before route provenance was introduced. */
  homeRoute?: CodexPaneHomeRoute
  /** Intentionally different from the host's selection when this pane started. */
  autoRoutedFromAccountId?: string
}

export type CodexPaneAccountRegistryFile = {
  version: 2
  panes: Record<string, CodexPaneAccountRecord>
}
