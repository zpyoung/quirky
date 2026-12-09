export const BUN_INTERPRETER_ENV = 'BUN_BE_BUN'
export const TERMINAL_HOST_BIN_ENV = 'QUIRKY_TERMINAL_HOST_BIN'

export function stripDaemonLaunchEnvironment(env: NodeJS.ProcessEnv): void {
  delete env[BUN_INTERPRETER_ENV]
  delete env[TERMINAL_HOST_BIN_ENV]
}
