import { isNativeWindowsLocalPtySpawn } from '../../../runtime/terminal-model-query-authority'
import { isRestoreSpawnIntent } from '../../../../shared/host-spawn-admission'
import { SHELL_WITHOUT_SAVED_RESUME } from '../../../../shared/agent-session-resume'
import { SAVED_RESUME_STARTUP_ENV_KEYS } from '../../../../shared/setup-agent-sequencing'
import { resolvePtySpawnHostEnv } from '../spawn-host-env'
import type { PtyIpcSpawnState } from './spawn-state'

export async function assemblePtyIpcSpawnCodexEnv(ctx: PtyIpcSpawnState): Promise<void> {
  const args = ctx.args
  ctx.effectiveShellOverride = ctx.terminalRuntimeOptions.shellOverride
  ctx.nativeWindowsConptySpawn = isNativeWindowsLocalPtySpawn({
    connectionId: args.connectionId,
    cwd: args.cwd,
    shellOverride: ctx.effectiveShellOverride
  })
  const hostEnv = await resolvePtySpawnHostEnv({
    launchAgent: args.launchAgent,
    command: args.command,
    resumeProviderSession: args.resumeProviderSession,
    env: ctx.baseEnv,
    cwd: ctx.cwd,
    shellOverride: ctx.effectiveShellOverride,
    expectedWslDistro: ctx.expectedWslDistro,
    codexSelectionTarget: ctx.codexSelectionTarget,
    preAdopted: Boolean(ctx.preAdoptedStablePane),
    isDaemonHostSpawn: ctx.isDaemonHostSpawn,
    sessionId: ctx.effectiveSessionId,
    callerNamedSession: args.sessionId !== undefined,
    mintedSessionId: ctx.isMintedSessionId,
    resumeOnSelectedAccount: Boolean(args.replacesPtyId),
    checkSavedResume:
      !args.connectionId &&
      !ctx.paneAgentLaunch &&
      args.commandDelivery !== 'renderer' &&
      isRestoreSpawnIntent(args.spawnIntent),
    hostOwnedFreshLaunch:
      Boolean(ctx.paneAgentLaunch) &&
      !args.connectionId &&
      !args.spawnIntent &&
      !args.envToDelete?.includes('CODEX_HOME'),
    emptySessionIdSkipsHostEnv: false,
    requestedAgentTeamsPath: ctx.requestedAgentTeamsPath,
    provider: ctx.provider,
    deps: ctx.deps,
    mark: (phase) => ctx.spawnTiming.mark(phase)
  })
  ctx.savedResumeRefusal = hostEnv.savedResumeRefusal
  if (ctx.savedResumeRefusal) {
    ctx.args = {
      ...args,
      ...SHELL_WITHOUT_SAVED_RESUME,
      envToDelete: [...(args.envToDelete ?? []), ...SAVED_RESUME_STARTUP_ENV_KEYS]
    }
    ctx.effectiveLaunchConfig = undefined
  }
  ctx.codexResumeLaunch = hostEnv.codexResumeLaunch
  ctx.launchCommand = hostEnv.launchCommand
  ctx.baseEnv = hostEnv.baseEnv
  ctx.env = hostEnv.env
  ctx.selectedCodexHomePath = hostEnv.selectedCodexHomePath
  ctx.codexAutoFromAccountId = hostEnv.codexAutoFromAccountId
  ctx.codexResumeHomeSelected = hostEnv.codexResumeHomeSelected
  ctx.skipCodexHomeEnv = hostEnv.skipCodexHomeEnv
  ctx.stripInheritedQuirkyCodexHome = hostEnv.stripInheritedQuirkyCodexHome
  ctx.spawnTiming.mark('host_env')
}
