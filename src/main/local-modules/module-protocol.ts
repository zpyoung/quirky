import { webContents, type Session } from 'electron'
import { LOCAL_MODULE_SCHEME } from '../../shared/local-modules/artifacts'
import { localModuleArtifactResponse } from './artifact-store'

export const LOCAL_MODULE_CUSTOM_SCHEME: Electron.CustomScheme = {
  scheme: LOCAL_MODULE_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}

type TrustedSession = {
  session: Session
  entries: readonly string[]
}

const SUBRESOURCE_DESTINATIONS = { empty: true, script: true, style: true, image: true, font: true }
const NOT_FOUND = { status: 404, headers: { 'Cache-Control': 'no-store' } }

export function handleLocalModuleRequest(
  request: Request,
  entries: ReadonlySet<string>,
  eligibleWindow: (id: number) => boolean
): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }

  // Electron supplies the initiator independently of the renderer-controlled referrer and headers.
  const initiator = 'initiatorOrigin' in request ? request.initiatorOrigin : undefined
  const referrer = request.headers.get('referer') ?? request.referrer
  const entry = referrer.split(/[?#]/, 1)[0] ?? ''
  const localInitiator =
    (initiator === 'file://' || initiator === 'null') &&
    (!entry.startsWith('file:///') || entry === 'file:///' || entries.has(entry))
  const origin = request.headers.get('origin')
  const destination = request.headers.get('sec-fetch-dest')
  if (
    !localInitiator ||
    (origin !== null && origin !== 'null' && origin !== 'file://') ||
    (destination !== null && !Object.hasOwn(SUBRESOURCE_DESTINATIONS, destination))
  ) {
    return new Response(null, NOT_FOUND)
  }

  const headers = new Headers({
    'Access-Control-Allow-Origin': origin ?? 'null',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  return (
    localModuleArtifactResponse(request.url, request.method === 'HEAD', headers, eligibleWindow) ??
    new Response(null, NOT_FOUND)
  )
}

export function installLocalModuleProtocol(trustedSessions: readonly TrustedSession[]): void {
  for (const { session, entries } of trustedSessions) {
    const trustedEntries = new Set(entries)
    session.protocol.handle(LOCAL_MODULE_SCHEME, (request) =>
      handleLocalModuleRequest(request, trustedEntries, (id) => {
        const owner = webContents.fromId(id)
        return Boolean(
          owner &&
          !owner.isDestroyed() &&
          owner.session === session &&
          trustedEntries.has(owner.getURL().split(/[?#]/, 1)[0] ?? '')
        )
      })
    )
  }
}
