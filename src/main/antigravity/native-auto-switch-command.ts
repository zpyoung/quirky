import { tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'

/** Auto-switch only the ordinary host CLI, not shell compositions, resumes or alternate profiles. */
export function isFreshAntigravityAutoSwitchCommand(command: string | undefined): boolean {
  if (!command || /[\r\n$`*?]/.test(command)) {
    return false
  }
  const parsed = tokenizeStartupCommand(command, 'posix')
  if (!parsed.ok || parsed.spans.some((span) => span.divergesFromShell)) {
    return false
  }
  const [program, ...args] = parsed.tokens
  if (program !== 'agy') {
    return false
  }
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]
    const value = args[index + 1]
    if (
      (flag !== '--mode' && flag !== '--model' && flag !== '--effort') ||
      !value ||
      !/^[\w .()-]+$/.test(value) ||
      value.startsWith('-')
    ) {
      return false
    }
  }
  return true
}
