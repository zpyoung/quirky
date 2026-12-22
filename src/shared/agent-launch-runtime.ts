/** A local PTY's own spawn options. */
export type LocalPtyShellOptions = {
  shellOverride: string | undefined
}

/**
 * Where an agent launch runs, resolved once on its execution host: the platform its command is
 * built for and its PTY's shell. In memory only.
 */
export type AgentLaunchRuntime = {
  platform: NodeJS.Platform
  /** The spawn's own PTY options; empty for a remote host, which picks its own shell. */
  pty: LocalPtyShellOptions
}

/** A remote workspace is quoted for its own path's family; its host picks the shell. */
export function remoteExecutionPlatform(): NodeJS.Platform {
  return 'linux'
}
