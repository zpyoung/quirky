import { PLUGIN_VIEW_SCHEME } from '../../shared/plugins/plugin-chat-view'
import type { PluginViewFileReader } from './plugin-approvals'

export const PLUGIN_VIEW_CUSTOM_SCHEME: Electron.CustomScheme = {
  scheme: PLUGIN_VIEW_SCHEME,
  // the packaged window is file://, so a module import() from this scheme is a CORS fetch
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}

const CONTENT_HASH_PATTERN = /^[0-9a-f]{64}$/

function parsePluginViewUrl(rawUrl: string): { contentHash: string; path: string } | null {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== `${PLUGIN_VIEW_SCHEME}:` || !CONTENT_HASH_PATTERN.test(url.hostname)) {
      return null
    }
    const path = url.pathname.slice(1).split('/').map(decodeURIComponent).join('/')
    return path ? { contentHash: url.hostname, path } : null
  } catch {
    return null
  }
}

function mimeTypeFor(path: string): string | null {
  if (path.endsWith('.mjs')) {
    return 'text/javascript'
  }
  return path.endsWith('.css') ? 'text/css' : null
}

/** Answers one request for a view file; only what `readFile` vouches for is served. */
export async function handlePluginViewRequest(
  request: Request,
  readFile: PluginViewFileReader
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }
  const target = parsePluginViewUrl(request.url)
  const mimeType = target ? mimeTypeFor(target.path) : null
  if (!target || !mimeType) {
    return new Response(null, { status: 404 })
  }
  try {
    const content = await readFile(target.contentHash, target.path)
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
