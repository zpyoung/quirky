import { existsSync } from 'node:fs'
import { getAppEnvironment } from '../../shared/app-environment'
import { recognizeAgentProcessFromCommandLine } from '../../shared/agent-process-recognition'
import { usesAntigravityHostCredentialAuthority } from './native-credential-backend'
import { createEncryptedAntigravityAccountStore } from './native-account-store'
import { getAntigravityAccountService, getAntigravityAccountVaultPath } from './native-account-host'
import { isFreshAntigravityAutoSwitchCommand } from './native-auto-switch-command'

export async function prepareAntigravityAccountForLaunch(args: {
  launchAgent?: string
  command?: string
  connectionId?: string | null
  isWsl?: boolean
  env?: NodeJS.ProcessEnv
  envIsComplete?: boolean
  envToDelete?: readonly string[]
  hostOwnedFreshLaunch?: boolean
}): Promise<void> {
  const agent =
    args.launchAgent ??
    (args.command ? recognizeAgentProcessFromCommandLine(args.command)?.agent : null)
  // Client snapshots never select accounts for a relay or a client-selected distro.
  if (agent !== 'antigravity' || args.connectionId || args.isWsl) {
    return
  }
  const path = getAntigravityAccountVaultPath()
  if (!existsSync(path)) {
    return
  }
  if (!createEncryptedAntigravityAccountStore(path).read().selectedAccountId) {
    return
  }
  const env = args.envIsComplete ? { ...args.env } : { ...process.env, ...args.env }
  for (const key of args.envToDelete ?? []) {
    delete env[key]
  }
  const hostHome = getAppEnvironment().getPath('home')
  if (
    args.envToDelete?.some((key) => ['HOME', 'USERPROFILE'].includes(key)) ||
    !usesAntigravityHostCredentialAuthority(env, hostHome)
  ) {
    throw new Error(
      'This agy launch uses a different credential authority from the selected Antigravity account.'
    )
  }
  const service = getAntigravityAccountService({ runtime: 'host' })
  if (args.hostOwnedFreshLaunch && isFreshAntigravityAutoSwitchCommand(args.command)) {
    await service.prepareForLaunch(true)
  } else {
    await service.prepareForLaunch()
  }
}
