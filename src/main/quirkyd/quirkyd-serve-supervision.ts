import process from 'node:process'
import { QUIRKY_SERVE_SUPERVISED_ENV } from '../../shared/serve-supervised-terminal-durability'

/** A supervised service must not hand out terminals that its next restart would kill. */
export class QuirkydTerminalsNotDurableError extends Error {
  constructor(readonly daemonFailure: string) {
    super(
      `The terminal daemon did not start (${daemonFailure}). This server runs under a service ` +
        'manager, so it will not start with terminals that a restart would lose; the supervisor ' +
        'retries with backoff.'
    )
    this.name = 'QuirkydTerminalsNotDurableError'
  }
}

/** Read once and drop it, so nothing quirkyd starts inherits it. */
export function takeQuirkydServeSupervision(env: NodeJS.ProcessEnv = process.env): boolean {
  const supervised = env[QUIRKY_SERVE_SUPERVISED_ENV] === '1'
  delete env[QUIRKY_SERVE_SUPERVISED_ENV]
  return supervised
}
