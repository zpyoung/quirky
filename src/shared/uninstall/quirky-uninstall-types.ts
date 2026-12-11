/** How this copy of Quirky was installed; decides the last step the user takes to delete the app. */
export type QuirkyUninstallInstallKind = 'mac-app' | 'unknown'

/** One part of the cleanup, run in this order. */
export type QuirkyUninstallStep =
  | 'agent-hooks'
  | 'cli-command'
  | 'background-service'
  | 'hook-scripts'
  | 'ssh-hosts'
  | 'terminal-daemon'

export const QUIRKY_UNINSTALL_STEPS: readonly QuirkyUninstallStep[] = [
  'agent-hooks',
  'cli-command',
  'background-service',
  'hook-scripts',
  'ssh-hosts',
  'terminal-daemon'
]

/**
 * `kept-shared`: another Quirky build still uses it, so it stays.
 * `needs-user`: Quirky can't do it from here (an offline SSH host); the entry says why.
 */
export type QuirkyUninstallEntryState =
  | 'present'
  | 'removed'
  | 'kept-shared'
  | 'needs-user'
  | 'error'

/** A file Quirky changes; `quirkyData` is set when it sits in Quirky's own data folder. */
export type QuirkyUninstallPath = {
  /** The full path, with the home folder shown as `~`. */
  path: string
  /** `relative` is the part after the data folder. */
  quirkyData: { kind: 'codex-account' | 'app-data'; relative: string } | null
}

export type QuirkyUninstallAgentEntry = {
  agent: string
  /** Every file Quirky changes or deletes for this agent. */
  paths: QuirkyUninstallPath[]
  state: QuirkyUninstallEntryState
  /** One short line, e.g. "Permission denied". */
  detail: string | null
}

export type QuirkyUninstallHostEntry = {
  hostId: string
  label: string
  connected: boolean
  state: QuirkyUninstallEntryState
  detail: string | null
}

export type QuirkyUninstallSimpleEntry = {
  /** What the row shows on the right: a path, a command name, or a service label. */
  location: string
  state: QuirkyUninstallEntryState
  detail: string | null
}

/** What would change, and after a step runs, what did. Steps with nothing to do are null or empty. */
export type QuirkyUninstallPlan = {
  installKind: QuirkyUninstallInstallKind
  agents: QuirkyUninstallAgentEntry[]
  cliCommand: (QuirkyUninstallSimpleEntry & { commandName: string }) | null
  backgroundService: QuirkyUninstallSimpleEntry | null
  hookScripts: QuirkyUninstallSimpleEntry | null
  hosts: QuirkyUninstallHostEntry[]
  /** Absent from older desktop clients' plans. */
  terminalDaemon?: QuirkyUninstallSimpleEntry | null
  /** Set when another Quirky build still uses the shared hooks. */
  otherQuirkyBuildName: string | null
  /** The app bundle to reveal, when there is one. */
  appPath: string | null
}

export type QuirkyUninstallRunStepArgs = {
  step: QuirkyUninstallStep
  /** Retry only these agents or hosts. */
  only?: string[]
}

export type QuirkyUninstallFinishAction = 'quit' | 'reveal-app'
