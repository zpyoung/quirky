import type { QuirkydDeploymentLink, RuntimeSshTunnelLink } from './runtime-environments'
import type { QuirkydWslDeploymentLink } from './wsl-host-deployment-link'

/**
 * What kind of host serves a runtime environment. Switch on `kind` (lint requires the switch to be
 * exhaustive), so a new kind fails the build at every switch on it.
 * `network`: reached over the network (paired by link or token).
 * `ssh`: reached through an SSH tunnel (SSH access or SSH-managed).
 * `wsl`: a distro on this computer, reached over the wsl.exe bridge.
 */
export type RuntimeEnvironmentHost<T> =
  | { kind: 'network'; environment: T }
  | { kind: 'ssh'; environment: T }
  | { kind: 'wsl'; environment: T; deployment: QuirkydWslDeploymentLink }

export function classifyRuntimeEnvironmentHost<
  T extends {
    quirkydDeployment?: QuirkydDeploymentLink | null
    sshAccess?: RuntimeSshTunnelLink | null
  }
>(environment: T): RuntimeEnvironmentHost<T> {
  const deployment = environment.quirkydDeployment
  if (!deployment) {
    return environment.sshAccess ? { kind: 'ssh', environment } : { kind: 'network', environment }
  }
  switch (deployment.kind) {
    // Why undefined: SSH deployment links are persisted without their kind.
    case undefined:
    case 'ssh':
      return { kind: 'ssh', environment }
    case 'wsl':
      return { kind: 'wsl', environment, deployment }
  }
}
