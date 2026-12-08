import { expect, it } from 'vitest'
import { seedStartupPromptSuppressionEnv } from './shell-startup-prompt-suppression-env'

it('suppresses the Oh-My-Zsh update prompt only for startup commands, keeping caller overrides', () => {
  const launchEnv = (
    hasStartupCommand: boolean,
    env: Record<string, string> = {},
    envToDelete?: string[]
  ): Record<string, string> => {
    seedStartupPromptSuppressionEnv(env, { hasStartupCommand, envToDelete })
    return env
  }

  expect(launchEnv(true).DISABLE_AUTO_UPDATE).toBe('true')
  expect(launchEnv(false).DISABLE_AUTO_UPDATE).toBeUndefined()
  expect(launchEnv(true, {}, ['DISABLE_AUTO_UPDATE']).DISABLE_AUTO_UPDATE).toBeUndefined()
  expect(launchEnv(true, { DISABLE_AUTO_UPDATE: 'false' }).DISABLE_AUTO_UPDATE).toBe('false')
  expect(launchEnv(false).POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD).toBe('true')
})
