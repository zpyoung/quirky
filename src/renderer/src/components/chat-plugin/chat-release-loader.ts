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

const HELD_MEDIA = 'not all'

const loadGenerations = new Map<string, number>()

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

/** Adds a stylesheet that downloads but matches no media, so it cannot affect the live document. */
function appendHeldStylesheet(
  releaseId: string,
  href: string,
  generation: number,
  created: HTMLLinkElement[]
): Promise<void> {
  // a link added by an abandoned load is removed when that load ends, so a newer load can't reuse it
  const existing = releaseStyleLinks(releaseId).find(
    (link) =>
      link.getAttribute('href') === href && link.dataset.chatReleaseLoad === String(generation)
  )
  if (existing) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.media = HELD_MEDIA
    link.href = href
    link.dataset.chatRelease = releaseId
    link.dataset.chatReleaseLoad = String(generation)
    link.addEventListener('load', () => resolve(), { once: true })
    link.addEventListener('error', () => reject(new Error(`Stylesheet failed to load: ${href}`)), {
      once: true
    })
    created.push(link)
    document.head.append(link)
  })
}

/** Shows or holds a loaded release's stylesheets without refetching them on a view swap. */
export function applyChatReleaseStyles(releaseId: string, visible = true): void {
  for (const link of releaseStyleLinks(releaseId)) {
    if (visible) {
      link.removeAttribute('media')
    } else {
      link.media = HELD_MEDIA
    }
  }
}

/** Removes the stylesheets a release added; safe for a release that never loaded. */
export function unloadChatReleaseStyles(releaseId: string): void {
  for (const link of releaseStyleLinks(releaseId)) {
    link.remove()
  }
}

/**
 * Makes every load of `releaseId` started so far discard what it produces: a late stylesheet
 * skips the import, and a late import's module is dropped along with the links that load added.
 */
export function abandonChatReleaseLoad(releaseId: string): void {
  loadGenerations.set(releaseId, (loadGenerations.get(releaseId) ?? 0) + 1)
}

/**
 * Checks `entry` against this host, downloads its stylesheets without applying them and imports
 * its view module. A release whose required host modules are missing is never imported. Never
 * throws.
 */
export async function loadChatRelease(entry: ChatReleaseEntry): Promise<ChatReleaseLoadResult> {
  const generation = loadGenerations.get(entry.releaseId) ?? 0
  const created: HTMLLinkElement[] = []
  const abandoned = (): boolean => (loadGenerations.get(entry.releaseId) ?? 0) !== generation
  const discardAbandoned = (): ChatReleaseLoadResult => {
    for (const link of created) {
      link.remove()
    }
    return { ok: false, reason: 'load-error', detail: 'Load was abandoned' }
  }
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
    await Promise.all(
      entry.styles.map((href) => appendHeldStylesheet(entry.releaseId, href, generation, created))
    )
    if (abandoned()) {
      return discardAbandoned()
    }
    const module = readChatViewModule(await import(/* @vite-ignore */ entry.url))
    if (abandoned()) {
      return discardAbandoned()
    }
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
    if (abandoned()) {
      return discardAbandoned()
    }
    unloadChatReleaseStyles(entry.releaseId)
    return { ok: false, reason: 'load-error', detail: describeError(error) }
  }
}
