import type { SshTarget } from '../../shared/ssh-types'
import type { RemoteInstallTransport } from '../managed-server/install/remote-install-transport'

/** The host an quirkyd transport reaches; an SSH target. */
export type QuirkydHostTarget = SshTarget

/** The host connection quirkyd deploy, activation, serving and lifecycle code runs over. */
export type QuirkydHostTransport = RemoteInstallTransport & {
  /** Keys per-host state (remote context, wake dedupe) to the target it reaches. */
  getTarget(): QuirkydHostTarget
}
