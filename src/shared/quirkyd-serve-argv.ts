import { QUIRKYD_LOOPBACK_BIND_HOST } from './quirkyd-bind-address'

const ALL_INTERFACES_BIND_HOST = '0.0.0.0'

/**
 * The argv `quirky serve` hands a serve host: Electron as `--serve-*`, quirkyd as plain flags. Shared so
 * quirkyd's own tests run the exact command line the CLI builds (#30120 dropped one across it).
 */
export type ServeQuirkyAppArgs = {
  json?: boolean
  port?: string | null
  bind?: string | null
  pairingAddress?: string | null
  noPairing?: boolean
  mobilePairing?: boolean
  grantDesktopControl?: boolean
  allowPublic?: boolean
  refusePublic?: boolean
  requireE2EEV2?: boolean
  recipeJson?: boolean
  projectRoot?: string | null
  /** Starts Electron serve despite a remembered macOS startup abort in this environment. */
  force?: boolean
  /** Restart the server under a service manager instead of exiting with it; never inferred. */
  supervise?: boolean
}

/** Serialize optional serve flags for either the CLI or Electron's internal argv form. */
export function serveOptionArgs(args: ServeQuirkyAppArgs, prefix: '--' | '--serve-'): string[] {
  return [
    ...(args.json ? [`${prefix}json`] : []),
    ...(args.port ? [`${prefix}port`, args.port] : []),
    ...(args.bind ? [`${prefix}bind`, args.bind] : []),
    ...(args.pairingAddress ? [`${prefix}pairing-address`, args.pairingAddress] : []),
    ...(args.noPairing ? [`${prefix}no-pairing`] : []),
    ...(args.mobilePairing ? [`${prefix}mobile-pairing`] : []),
    ...(args.grantDesktopControl ? [`${prefix}grant-desktop-control`] : []),
    ...(args.allowPublic ? [`${prefix}allow-public`] : []),
    ...(args.refusePublic ? [`${prefix}refuse-public`] : []),
    ...(args.requireE2EEV2 ? [`${prefix}require-e2ee-v2`] : []),
    ...(args.recipeJson && args.projectRoot
      ? [`${prefix}recipe-json`, `${prefix}project-root`, args.projectRoot]
      : [])
  ]
}

// Why loopback: quirkyd pins its bind, so a wide default would expose every unattended host;
// `--mobile-pairing` opts in to LAN reach. A null default leaves the bind to standalone quirkyd.
export function quirkydServeArgs(
  args: ServeQuirkyAppArgs,
  webClientRoot?: string,
  defaultBindHost: string | null = QUIRKYD_LOOPBACK_BIND_HOST
): string[] {
  const { bind, ...options } = args
  const bindHost = bind ?? (args.mobilePairing ? ALL_INTERFACES_BIND_HOST : defaultBindHost)
  return [
    ...(bindHost === null ? [] : ['--bind', bindHost]),
    ...serveOptionArgs(options, '--'),
    ...(webClientRoot ? ['--web-client-root', webClientRoot] : [])
  ]
}
