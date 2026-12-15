import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { protocol } from 'electron'
import { readStoredRelease } from './chat-release-store'

export const CHAT_RELEASE_SCHEME = 'quirky-chat-release'

export const CHAT_RELEASE_CUSTOM_SCHEME: Electron.CustomScheme = {
  scheme: CHAT_RELEASE_SCHEME,
  // the packaged window is file://, so a module import() from this scheme is a CORS fetch
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}

const RELEASE_ID_PATTERN = /^[0-9a-f]{64}$/
const FILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** Resolves one manifest-listed file of a stored release, or null if it is absent or fails its hash. */
export type ChatReleaseFileReader = (releaseId: string, fileName: string) => Promise<Buffer | null>

export function chatReleaseUrl(releaseId: string, fileName: string): string {
  return `${CHAT_RELEASE_SCHEME}://release/${releaseId}/${fileName}`
}

function parseChatReleaseUrl(rawUrl: string): { releaseId: string; fileName: string } | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== `${CHAT_RELEASE_SCHEME}:` || url.hostname !== 'release') {
    return null
  }
  const [empty, releaseId, fileName, ...rest] = url.pathname.split('/')
  if (
    empty !== '' ||
    rest.length > 0 ||
    !releaseId ||
    !fileName ||
    !RELEASE_ID_PATTERN.test(releaseId) ||
    !FILE_NAME_PATTERN.test(fileName)
  ) {
    return null
  }
  return { releaseId, fileName }
}

function mimeTypeFor(fileName: string): string | null {
  if (fileName.endsWith('.mjs')) {
    return 'text/javascript'
  }
  if (fileName.endsWith('.css')) {
    return 'text/css'
  }
  return null
}

export async function handleChatReleaseRequest(
  request: Request,
  readFile: ChatReleaseFileReader
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }
  const target = parseChatReleaseUrl(request.url)
  const mimeType = target ? mimeTypeFor(target.fileName) : null
  if (!target || !mimeType) {
    return new Response(null, { status: 404 })
  }
  try {
    const content = await readFile(target.releaseId, target.fileName)
    if (!content) {
      return new Response(null, { status: 404 })
    }
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(content), {
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(content.length),
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }
    })
  } catch {
    return new Response(null, { status: 404 })
  }
}

/** One manifest-listed file of a stored release, re-hashed against the manifest; null if anything is off. */
export async function readStoredReleaseFile(
  root: string,
  releaseId: string,
  fileName: string
): Promise<Buffer | null> {
  const stored = await readStoredRelease(root, releaseId)
  if (!stored || !Object.hasOwn(stored.manifest.files, fileName)) {
    return null
  }
  const expected = stored.manifest.files[fileName]
  try {
    const content = await readFile(join(root, 'releases', releaseId, fileName))
    const sha256 = createHash('sha256').update(content).digest('hex')
    return content.length === expected.bytes && sha256 === expected.sha256 ? content : null
  } catch {
    return null
  }
}

export function installChatReleaseProtocolHandler(root: string): void {
  protocol.handle(CHAT_RELEASE_SCHEME, (request) =>
    handleChatReleaseRequest(request, (releaseId, fileName) =>
      readStoredReleaseFile(root, releaseId, fileName)
    )
  )
}
