const POWERLEVEL10K_WIZARD_DISABLE_ENV = 'POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD'
const OH_MY_ZSH_AUTO_UPDATE_DISABLE_ENV = 'DISABLE_AUTO_UPDATE'

/** Interactive rc-file prompts block shell-ready and swallow the first bytes of a queued startup command. */
export function seedStartupPromptSuppressionEnv(
  env: Record<string, string>,
  options: { hasStartupCommand: boolean; envToDelete?: readonly string[] }
): void {
  // Users can still run p10k configure manually; plain shells keep Oh-My-Zsh's update prompt.
  const keys = options.hasStartupCommand
    ? [POWERLEVEL10K_WIZARD_DISABLE_ENV, OH_MY_ZSH_AUTO_UPDATE_DISABLE_ENV]
    : [POWERLEVEL10K_WIZARD_DISABLE_ENV]
  for (const key of keys) {
    if (!options.envToDelete?.includes(key)) {
      env[key] ??= 'true'
    }
  }
}
