import { basename, delimiter } from 'node:path'

export const SHELL_PATH_DELIMITER = '__QUIRKY_SHELL_PATH__'

/** Build the login PATH probe in the selected shell's native syntax. */
export function shellPathProbe(shell: string): {
  args: string[]
  pathDelimiter: string
  detached: boolean
} {
  return { ...shellPathProbeCommand(shell), detached: true }
}

function shellPathProbeCommand(shell: string): { args: string[]; pathDelimiter: string } {
  if (basename(shell).toLowerCase() === 'nu') {
    // Why: Nushell's PATH is a list; POSIX "$PATH" prints a literal instead.
    const command = [
      `print -n '${SHELL_PATH_DELIMITER}';`,
      'print -n ($env.PATH | str join (char esep));',
      `print -n '${SHELL_PATH_DELIMITER}'`
    ].join(' ')
    // Why: existing interactive login flags preserve $nu.is-interactive configuration.
    return { args: ['-ilc', command], pathDelimiter: delimiter }
  }
  const command =
    `printf '%s' '${SHELL_PATH_DELIMITER}'; printf '%s' "$PATH"; ` +
    `printf '%s' '${SHELL_PATH_DELIMITER}'`
  return { args: ['-ilc', command], pathDelimiter: delimiter }
}
