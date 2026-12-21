import { randomBytes } from 'node:crypto'
import type { Session, WebContents, WebFrameMain } from 'electron'
import { LOCAL_MODULE_ORIGIN, LOCAL_MODULE_SCHEME } from '../../shared/local-modules/artifacts'
import type { LocalModuleWindowStatus } from '../../shared/local-modules/control'
import { localModuleArtifactResponse, type ArtifactRefusal } from './artifact-store'

export const LOCAL_MODULE_CUSTOM_SCHEME: Electron.CustomScheme = {
  scheme: LOCAL_MODULE_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}

type DesktopEntry = NonNullable<LocalModuleWindowStatus['entry']>
type TrustedSession = { session: Session; entry: DesktopEntry }
type RefusalCode =
  | ArtifactRefusal
  | 'method'
  | 'frame'
  | 'initiator'
  | 'grant-missing'
  | 'grant-mismatch'
  | 'origin'
  | 'destination'

type Grant = {
  contents: WebContents
  frame: WebFrameMain
  url: string
  method: string
  expiry: NodeJS.Timeout
}

const GRANT_HEADER = 'sec-quirky-local-module-grant'
const GRANT_TIMEOUT = 15_000
const READ_METHODS = { GET: true, HEAD: true }
const SUBRESOURCE_DESTINATIONS = { empty: true, script: true, style: true, image: true, font: true }
const NOT_FOUND = { status: 404, headers: { 'Cache-Control': 'no-store' } }

function logRefusal(code: RefusalCode): void {
  console.warn(`[local modules] Artifact request refused (${code})`)
}

function cancelRequest(
  code: RefusalCode,
  callback: (response: Electron.BeforeSendResponse) => void
): void {
  logRefusal(code)
  callback({ cancel: true })
}

function notFound(code: RefusalCode): Response {
  logRefusal(code)
  return new Response(null, NOT_FOUND)
}

function isLocalInitiator(origin: unknown): boolean {
  // Electron either serializes a file/opaque origin as file:// or null, or omits it.
  // These values are not proof of identity; only a native frame match grants access.
  return origin === undefined || origin === 'file://' || origin === 'null'
}

function artifactUrl(url: string): string {
  // SVG fragments choose an element in the same response, not a different artifact.
  const fragment = url.indexOf('#')
  return fragment === -1 ? url : url.slice(0, fragment)
}

export function installLocalModuleProtocol(
  trustedSessions: readonly TrustedSession[],
  isConnectedFrame: (contents: WebContents, frame: WebFrameMain, entry: DesktopEntry) => boolean
): void {
  for (const { session, entry } of trustedSessions) {
    const grants = new Map<string, Grant>()
    const isTrustedFrame = (contents: WebContents, frame: WebFrameMain): boolean =>
      !contents.isDestroyed() &&
      contents.session === session &&
      isConnectedFrame(contents, frame, entry)

    // Protocol.handle exposes no frame. Stamp a one-use grant at the native request boundary,
    // not from an Origin or Referer. Use a different event from the default-session proxy guard.
    session.webRequest.onBeforeSendHeaders(
      {
        urls: [`${LOCAL_MODULE_ORIGIN}/*`],
        types: ['script', 'stylesheet', 'image', 'font', 'xhr']
      },
      (details, callback) => {
        const { webContents: contents, frame, method, initiatorOrigin, requestHeaders } = details
        if (!Object.hasOwn(READ_METHODS, method)) {
          return cancelRequest('method', callback)
        }
        if (!contents || !frame || !isTrustedFrame(contents, frame)) {
          return cancelRequest('frame', callback)
        }
        if (!isLocalInitiator(initiatorOrigin)) {
          return cancelRequest('initiator', callback)
        }

        const token = randomBytes(16).toString('hex')
        const expiry = setTimeout(() => grants.delete(token), GRANT_TIMEOUT).unref()
        grants.set(token, { contents, frame, url: artifactUrl(details.url), method, expiry })
        for (const name in requestHeaders) {
          if (name.toLowerCase() === GRANT_HEADER) {
            delete requestHeaders[name]
          }
        }
        requestHeaders[GRANT_HEADER] = token
        callback({ requestHeaders })
      }
    )

    session.protocol.handle(LOCAL_MODULE_SCHEME, (request) => {
      if (!Object.hasOwn(READ_METHODS, request.method)) {
        logRefusal('method')
        return new Response(null, {
          status: 405,
          headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }
        })
      }
      const token = request.headers.get(GRANT_HEADER)
      const grant = token === null ? undefined : grants.get(token)
      if (!token || !grant) {
        return notFound('grant-missing')
      }
      grants.delete(token)
      clearTimeout(grant.expiry)
      const url = artifactUrl(request.url)
      if (grant.url !== url || grant.method !== request.method) {
        return notFound('grant-mismatch')
      }
      if (!isTrustedFrame(grant.contents, grant.frame)) {
        return notFound('frame')
      }
      const initiator = 'initiatorOrigin' in request ? request.initiatorOrigin : undefined
      if (!isLocalInitiator(initiator)) {
        return notFound('initiator')
      }
      const origin = request.headers.get('origin')
      if (origin !== null && origin !== 'null' && origin !== 'file://') {
        return notFound('origin')
      }
      const destination = request.headers.get('sec-fetch-dest')
      if (destination !== null && !Object.hasOwn(SUBRESOURCE_DESTINATIONS, destination)) {
        return notFound('destination')
      }

      const response = localModuleArtifactResponse(
        url,
        request.method === 'HEAD',
        origin ?? 'null',
        grant.contents.id
      )
      return typeof response === 'string' ? notFound(response) : response
    })
  }
}
