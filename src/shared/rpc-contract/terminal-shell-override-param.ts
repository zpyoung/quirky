import { z } from 'zod'

// Why still accepted: older clients send a Windows shell name, keyed to the spelling they expect back.
const CANONICAL_SHELL_OVERRIDES: ReadonlyMap<string, string> = new Map([
  ['powershell.exe', 'powershell.exe'],
  ['powershell', 'powershell.exe'],
  ['pwsh.exe', 'pwsh.exe'],
  ['pwsh', 'pwsh.exe'],
  ['cmd.exe', 'cmd.exe'],
  ['cmd', 'cmd.exe'],
  ['wsl.exe', 'wsl.exe'],
  ['wsl', 'wsl.exe'],
  ['bash.exe', 'bash.exe'],
  ['bash', 'bash.exe'],
  ['git-bash', 'git-bash']
])

export const WindowsShellOverrideParam = z
  .string()
  .refine((shell) => CANONICAL_SHELL_OVERRIDES.has(shell.toLowerCase()), {
    message: `shell must be one of: ${[...CANONICAL_SHELL_OVERRIDES.keys()].sort().join(', ')}`
  })
  .transform((shell) => CANONICAL_SHELL_OVERRIDES.get(shell.toLowerCase()) ?? shell)
