import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-environment'

export type OrchestrationCliCommand = 'quirky' | 'quirky-dev' | 'quirky-ide'

/** Dev builds run the CLI as `quirky-dev`; a packaged app, or a process with no app, must not advertise it. */
export function runtimeOrchestrationCliCommand(): OrchestrationCliCommand | undefined {
  return hasAppEnvironment() && !getAppEnvironment().isPackaged() ? 'quirky-dev' : undefined
}

/** What a local terminal is told to run; a structured session is always one. */
export function localOrchestrationCliCommand(): OrchestrationCliCommand {
  return runtimeOrchestrationCliCommand() ?? 'quirky'
}

export function resolveTerminalOrchestrationCliCommand(args: {
  connectionId: string | null
  worktreeId: string
  runtimeCliCommand?: OrchestrationCliCommand
}): OrchestrationCliCommand {
  if (args.connectionId) {
    return 'quirky'
  }
  if (args.runtimeCliCommand) {
    return args.runtimeCliCommand
  }
  return 'quirky'
}
