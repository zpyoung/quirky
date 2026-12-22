import { quotePosixShell } from '../../src/shared/shell-argument-quoting'

function quoteTerminalArg(value: string): string {
  return quotePosixShell(value)
}

export function nodeTerminalCommand(args: readonly string[]): string {
  const nodeExecutable = quoteTerminalArg(process.execPath)
  const executable = nodeExecutable

  // Why: Windows CI shells do not always inherit setup-node's PATH, so E2E
  // terminal probes must invoke the runner's Node executable directly.
  return [executable, ...args.map(quoteTerminalArg)].join(' ')
}
