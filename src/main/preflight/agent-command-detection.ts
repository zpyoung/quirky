import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import { detectCommandsInInstallDirs } from '../../shared/local-agent-install-dir-detection'
import type { PreflightRuntimeContext } from '../ipc/preflight-runtime-target'
import { isCommandOnPath } from '../ipc/preflight-command-exec'
import { buildLocalPreflightEnv } from '../ipc/preflight-local-env'
import { readGuestWindowsDriveMounts } from '../ipc/wsl-guest-windows-drive-path'
import { hasPathSeparatorToken } from '../../shared/managed-agent-command-token'

export async function detectAgentCommandsOnHost(
  commands: readonly string[],
  options: { connectionId?: string | null; context?: PreflightRuntimeContext } = {}
): Promise<Set<string>> {
  if (options.connectionId) {
    throw new SshHostNotServedError(options.connectionId)
  }
  const pathChecks = await Promise.all(
    commands.map(async (cmd) => ({
      cmd,
      installedOnPath: await isCommandOnPath(cmd)
    }))
  )
  // A path was already checked directly; the install-dir fallback would count any absolute path as found.
  const missedCommands = pathChecks
    .filter((check) => !check.installedOnPath && !hasPathSeparatorToken(check.cmd))
    .map(({ cmd }) => cmd)
  // Why: PATH may still be unhydrated on a cold GUI launch; bulk resolution
  // computes user install dirs once instead of blocking once per missed CLI.
  // Same PATH as the walk above: a WSL host's quirkyd must not re-admit /mnt/<drive> shims.
  // Elsewhere (Windows included) keep the process PATH the fallback always searched.
  const guestMounts = readGuestWindowsDriveMounts()
  const installDirCommands = detectCommandsInInstallDirs(
    missedCommands,
    guestMounts.length > 0 ? buildLocalPreflightEnv(guestMounts)?.PATH : undefined
  )
  const foundCommands = new Set(
    pathChecks
      .filter(({ cmd, installedOnPath }) => installedOnPath || installDirCommands.has(cmd))
      .map(({ cmd }) => cmd)
  )
  return foundCommands
}
