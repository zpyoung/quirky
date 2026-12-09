/**
 * The argv `quirky serve` hands a serve host: Electron as `--serve-*`, quirkyd as plain flags. Shared so
 * quirkyd's own tests run the exact command line the CLI builds (#30120 dropped one across it).
 */
export type ServeQuirkyAppArgs = {
  json?: boolean
  port?: string | null
  bind?: string
  pairingAddress?: string | null
  noPairing?: boolean
  mobilePairing?: boolean
  grantDesktopControl?: boolean
  recipeJson?: boolean
  projectRoot?: string | null
  /** Starts Electron serve despite a remembered macOS startup abort in this environment. */
  force?: boolean
  /** Restart the server under a service manager instead of exiting with it; never inferred. */
  supervise?: boolean
}

export function serveOptionArgs(args: ServeQuirkyAppArgs, prefix: '--' | '--serve-'): string[] {
  return [
    ...(args.json ? [`${prefix}json`] : []),
    ...(args.port ? [`${prefix}port`, args.port] : []),
    ...(args.bind ? [`${prefix}bind`, args.bind] : []),
    ...(args.pairingAddress ? [`${prefix}pairing-address`, args.pairingAddress] : []),
    ...(args.noPairing ? [`${prefix}no-pairing`] : []),
    ...(args.mobilePairing ? [`${prefix}mobile-pairing`] : []),
    ...(args.grantDesktopControl ? [`${prefix}grant-desktop-control`] : []),
    ...(args.recipeJson && args.projectRoot
      ? [`${prefix}recipe-json`, `${prefix}project-root`, args.projectRoot]
      : [])
  ]
}

/** Desktop slots keep Electron serve's wide bind; standalone leaves the default to quirkyd. */
export function quirkydServeArgs(
  args: ServeQuirkyAppArgs,
  webClientRoot?: string,
  defaultBindHost: string | null = '0.0.0.0'
): string[] {
  const { bind = defaultBindHost, ...options } = args
  return [
    ...(bind === null ? [] : ['--bind', bind]),
    ...serveOptionArgs(options, '--'),
    ...(webClientRoot ? ['--web-client-root', webClientRoot] : [])
  ]
}
