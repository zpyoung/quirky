import { quotePosixShellUnlessPlainNoAt } from './shell-argument-quoting'

export function buildSetupRunnerCommand(runnerScriptPath: string): string {
  return `bash ${quotePosixShellUnlessPlainNoAt(runnerScriptPath)}`
}
