import type { ChatViewModule } from './chat-view-contract'

export type ChatReleaseLoadResult =
  | { ok: true; module: ChatViewModule }
  | { ok: false; reason: 'incompatible-host' | 'load-error'; detail: string }

type ChatReleaseEntry = {
  releaseId: string
  url: string
  styles: string[]
  requires: Record<string, string[]>
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readChatViewModule(imported: unknown): ChatViewModule | null {
  if (typeof imported !== 'object' || imported === null || !('chatViewModule' in imported)) {
    return null
  }
  const candidate = imported.chatViewModule
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    !('contract' in candidate) ||
    candidate.contract !== 1 ||
    !('ChatView' in candidate) ||
    typeof candidate.ChatView !== 'function'
  ) {
    return null
  }
  // SAFETY: a contract-1 view module exports a component that takes ChatViewProps.
  return candidate as ChatViewModule
}

function releaseStyleLinks(releaseId: string): HTMLLinkElement[] {
  return [...document.head.querySelectorAll<HTMLLinkElement>('link[data-chat-release]')].filter(
    (link) => link.dataset.chatRelease === releaseId
  )
}

function appendStylesheet(releaseId: string, href: string): Promise<void> {
  const existing = releaseStyleLinks(releaseId).find((link) => link.getAttribute('href') === href)
  if (existing) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.dataset.chatRelease = releaseId
    link.addEventListener('load', () => resolve(), { once: true })
    link.addEventListener('error', () => reject(new Error(`Stylesheet failed to load: ${href}`)), {
      once: true
    })
    document.head.append(link)
  })
}

/** Removes the stylesheets a release added; safe for a release that never loaded. */
export function unloadChatReleaseStyles(releaseId: string): void {
  for (const link of releaseStyleLinks(releaseId)) {
    link.remove()
  }
}

/**
 * Checks `entry` against this host, adds its stylesheets and imports its view module. A release
 * whose required host modules are missing is never imported. Never throws.
 */
export async function loadChatRelease(entry: ChatReleaseEntry): Promise<ChatReleaseLoadResult> {
  try {
    // lazy so the host module table stays out of the renderer boot graph
    const { installChatHostModuleRegistry } = await import('./chat-host-module-registry')
    const missing = installChatHostModuleRegistry().missing(entry.requires)
    if (missing.length > 0) {
      return {
        ok: false,
        reason: 'incompatible-host',
        detail: `Host modules missing: ${missing.join(', ')}`
      }
    }
    await Promise.all(entry.styles.map((href) => appendStylesheet(entry.releaseId, href)))
    const module = readChatViewModule(await import(/* @vite-ignore */ entry.url))
    if (!module) {
      unloadChatReleaseStyles(entry.releaseId)
      return {
        ok: false,
        reason: 'load-error',
        detail: 'Release does not export a contract 1 view'
      }
    }
    return { ok: true, module }
  } catch (error) {
    unloadChatReleaseStyles(entry.releaseId)
    return { ok: false, reason: 'load-error', detail: describeError(error) }
  }
}
