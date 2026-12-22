import { resolveQoderTerminalCommand } from '../../../runtime/qoder-terminal-command-resolution'
import type { PtyIpcSpawnState } from './spawn-state'

export async function preparePtyIpcQoderCommand(ctx: PtyIpcSpawnState): Promise<void> {
  // A pane's own agent launch was resolved by its plan, for the runtime its PTY uses.
  if (ctx.preAdoptedStablePane || ctx.paneAgentLaunch || ctx.args.launchAgent !== 'qoder') {
    return
  }
  const connectionId = ctx.args.connectionId
  const launch = await resolveQoderTerminalCommand(
    {
      launchAgent: ctx.args.launchAgent,
      command: ctx.launchCommand,
      launchConfig: ctx.effectiveLaunchConfig
    },
    {
      connectionId,
      shell: 'posix'
    }
  )
  ctx.launchCommand = launch.command
  ctx.effectiveLaunchConfig = launch.launchConfig
}
