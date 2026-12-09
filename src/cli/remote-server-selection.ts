import { quoteCliCommandArgument } from './shell-command-quote'

/** How this invocation chose a paired server: `label` names it, `flag` repeats it (absent when inherited from the environment). */
export type RemoteServerSelection = { label: string; flag?: string }

export function describeRemoteServerSelection(
  flags: ReadonlyMap<string, string | boolean>,
  env: NodeJS.ProcessEnv = process.env
): RemoteServerSelection | undefined {
  const environment = flags.get('environment')
  if (typeof environment === 'string') {
    return {
      label: `--environment ${environment}`,
      flag: `--environment ${quoteCliCommandArgument(environment)}`
    }
  }
  if (flags.has('pairing-code')) {
    // Never echo a pairing code into output an agent may log.
    return { label: '--pairing-code', flag: '--pairing-code <same code>' }
  }
  // Checked before --host: the CLI rewrites a QUIRKY_ENVIRONMENT selection into --host runtime:<id>.
  const ambientEnvironment = env.QUIRKY_ENVIRONMENT?.trim()
  if (ambientEnvironment) {
    return { label: `QUIRKY_ENVIRONMENT=${ambientEnvironment}` }
  }
  const host = flags.get('host')
  if (typeof host === 'string' && host.startsWith('runtime:')) {
    const environmentId = host.slice('runtime:'.length)
    return {
      label: `--host ${host}`,
      flag: `--environment ${quoteCliCommandArgument(environmentId)}`
    }
  }
  // An empty QUIRKY_PAIRING_CODE still wins and means local.
  const ambientPairing =
    env.QUIRKY_PAIRING_CODE !== undefined ? 'QUIRKY_PAIRING_CODE' : 'QUIRKY_REMOTE_PAIRING'
  return env[ambientPairing]?.trim() ? { label: ambientPairing } : undefined
}
