import { withFetchSkipAutoMaintenanceArgs } from '../../../shared/git-fetch-auto-maintenance'
import type { GitExecOptions } from './git-exec-options'
import type { ResolvedCommand } from './resolved-command'

export function resolveGitCommand(args: string[], options: GitExecOptions): ResolvedCommand {
  // A timeout or abort kills the process tree, which can strand maintenance.lock if fetch auto-maintenance is running.
  const spawnArgs =
    options.timeout !== undefined || options.signal !== undefined
      ? withFetchSkipAutoMaintenanceArgs(args)
      : args
  return { binary: 'git', args: spawnArgs, cwd: options.cwd }
}
