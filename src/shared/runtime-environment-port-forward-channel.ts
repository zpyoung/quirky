import type { PortForwardEntry } from './ssh-types'

/** Main → renderer: a paired server's forwards to this computer changed. */
export const RUNTIME_ENVIRONMENT_PORT_FORWARDS_CHANGED_CHANNEL =
  'runtimeEnvironments:portForwardsChanged'

export type RuntimeEnvironmentPortForwardsChanged = {
  environmentId: string
  forwards: PortForwardEntry[]
  /** Restored forwards moved to another local port; fetch them once with takeRestoredMoves. */
  movesPending?: true
}

/** A restored forward whose saved local port was taken, so it came back on another one. */
export type RestoredPortForwardMove = {
  environmentId: string
  remotePort: number
  previousLocalPort: number
  localPort: number
}
