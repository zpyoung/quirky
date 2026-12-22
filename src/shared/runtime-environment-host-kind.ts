import type { QuirkydDeploymentLink, RuntimeSshTunnelLink } from './runtime-environments'

/**
 * What kind of host serves a runtime environment. Switch on `kind` (lint requires the switch to be
 * exhaustive), so a new kind fails the build at every switch on it.
 * `network`: reached over the network (paired by link or token).
 * `ssh`: reached through an SSH tunnel (SSH access or SSH-managed).
 */
export type RuntimeEnvironmentHost<T> =
  | { kind: 'network'; environment: T }
  | { kind: 'ssh'; environment: T }

export function classifyRuntimeEnvironmentHost<
  T extends {
    quirkydDeployment?: QuirkydDeploymentLink | null
    sshAccess?: RuntimeSshTunnelLink | null
  }
>(environment: T): RuntimeEnvironmentHost<T> {
  return environment.quirkydDeployment || environment.sshAccess
    ? { kind: 'ssh', environment }
    : { kind: 'network', environment }
}
