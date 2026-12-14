// The signed-qualification journey's loopback Messages provider, compiled in only by the
// QUIRKY_MERCURY_JOURNEY_PROVIDER=main build switch (config/dark-build-switches.cjs), whose marker
// packaging refuses. Every other build folds mercuryJourneyProvider to null, so the relay keeps
// its one fixed Anthropic endpoint and no environment variable can move it.

import { request as httpRequest } from 'node:http'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import type { MercuryMessagesUpstream } from './mercury-messages-relay'

/** Substituted by electron.vite.config.ts; absent (off) in tests, the CLI and the web client. */
declare const QUIRKY_MERCURY_JOURNEY_PROVIDER: 'fixed' | 'main' | undefined

export const MERCURY_JOURNEY_PORT_ENV = 'QUIRKY_E2E_MERCURY_MESSAGES_PORT'

/** The one key a journey build lets the relay open: a fixture, worthless anywhere else. */
export const MERCURY_JOURNEY_FIXTURE_KEY = 'sk-ant-api03-quirky-journey-fixture-key-000000'

export type MercuryJourneyProvider = {
  upstream: MercuryMessagesUpstream
  /** Opens a profile's stored key only when it is the fixture key, so no real secret is sent. */
  openCredential: (open: (credentialRef: string) => string | null) => (ref: string) => string | null
}

class MercuryJourneyProviderRefusal extends Error {}

/** A decimal TCP port from 1 to 65535, written without sign, space or leading zero; else null. */
export function mercuryJourneyEndpoint(raw: string | undefined): URL | null {
  if (raw === undefined || !/^[1-9][0-9]{0,4}$/.test(raw) || Number(raw) > 65_535) {
    return null
  }
  return new URL(`http://127.0.0.1:${raw}/v1/messages`)
}

function within(child: string, parent: string): boolean {
  const real = (path: string): string => {
    try {
      return realpathSync(path)
    } catch {
      return resolve(path)
    }
  }
  const root = real(parent)
  const candidate = real(child)
  return candidate === root || candidate.startsWith(`${root}${sep}`)
}

function refusing(reason: string): MercuryMessagesUpstream {
  return {
    url: new URL('http://127.0.0.1:1/v1/messages'),
    request: () => {
      throw new MercuryJourneyProviderRefusal(reason)
    }
  }
}

/**
 * The journey provider for a journey build, ignoring whether this build is one. A missing or
 * malformed port, or a data folder outside the temporary directory, refuses every call; nothing
 * ever falls back to the network.
 */
export function mercuryJourneyProviderFor(
  env: NodeJS.ProcessEnv,
  dataDirectory: string,
  temporaryRoot: string = tmpdir()
): MercuryJourneyProvider {
  const endpoint = mercuryJourneyEndpoint(env[MERCURY_JOURNEY_PORT_ENV])
  let upstream: MercuryMessagesUpstream
  if (!within(dataDirectory, temporaryRoot)) {
    upstream = refusing('the journey provider serves only a temporary profile')
  } else if (endpoint === null) {
    upstream = refusing(`${MERCURY_JOURNEY_PORT_ENV} must be a loopback port`)
  } else {
    upstream = { url: endpoint, request: httpRequest }
  }
  return {
    upstream,
    openCredential: (open) => (ref) => {
      const key = open(ref)
      return key === MERCURY_JOURNEY_FIXTURE_KEY ? key : null
    }
  }
}

/** Null in every build but a journey build, which the build switch alone decides. */
export function mercuryJourneyProvider(dataDirectory: string): MercuryJourneyProvider | null {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  if (typeof QUIRKY_MERCURY_JOURNEY_PROVIDER === 'undefined') {
    return null
  }
  if (QUIRKY_MERCURY_JOURNEY_PROVIDER !== 'main') {
    return null
  }
  return mercuryJourneyProviderFor(process.env, dataDirectory)
}
