const POWERLEVEL10K_WIZARD_DISABLE_ENV = 'POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD'
const OH_MY_ZSH_AUTO_UPDATE_DISABLE_ENV = 'DISABLE_AUTO_UPDATE'

function shellName(shellPath: string): string {
  const posixBase = shellPath.replace(/\/+$/, '').split('/').pop() ?? ''
  const winBase =
    posixBase
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? ''
  return winBase.replace(/^[A-Za-z]:/, '').toLowerCase()
}

/** Standalone twin of the shell startup policy; a worker cannot import it. */
export function run(input: {
  shellPath: string
  hasStartupCommand: boolean
  envToDelete?: string[]
  env: Record<string, string>
}) {
  const name = shellName(input.shellPath)
  const env = { ...input.env }
  const keys = input.hasStartupCommand
    ? [POWERLEVEL10K_WIZARD_DISABLE_ENV, OH_MY_ZSH_AUTO_UPDATE_DISABLE_ENV]
    : [POWERLEVEL10K_WIZARD_DISABLE_ENV]
  for (const key of keys) {
    if (!input.envToDelete?.includes(key)) {
      env[key] ??= 'true'
    }
  }
  return { supportsStartupCommand: name === 'bash' || name === 'zsh' || name === 'fish', env }
}
