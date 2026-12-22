import type { ComponentType } from 'react'
import { chatViewKitShortfall } from '@/lib/plugin-chat-view-kit-check'
import type { PluginChatViewProps } from '../../../../packages/plugin-sdk/chat-view'
import { importPluginChatViewModule } from './plugin-chat-view-import'
import type { PluginChatViewProblem, ReadyPluginChatView } from './plugin-chat-view-selection'

export type LoadedPluginChatView =
  | { ok: true; ChatView: ComponentType<PluginChatViewProps> }
  | { ok: false; problem: PluginChatViewProblem }

const IMPORT_TIMEOUT_MS = 10_000

const loaded = new Map<string, ComponentType<PluginChatViewProps>>()
/** How many imports of each entry were given up on. */
const abandonedImports = new Map<string, number>()

function isComponent(value: unknown): value is ComponentType<PluginChatViewProps> {
  return (
    typeof value === 'function' ||
    (typeof value === 'object' && value !== null && '$$typeof' in value)
  )
}

function failure(reason: PluginChatViewProblem['reason'], detail: string): LoadedPluginChatView {
  return { ok: false, problem: { reason, detail } }
}

/** Imports a view's module, giving up after ten seconds unless `signal` drops the wait first. */
async function importWithinLimit(entryUrl: string, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted()
  const attempt = abandonedImports.get(entryUrl) ?? 0
  // import() hands back the same unfinished module for an address it was already given
  const url = attempt === 0 ? entryUrl : `${entryUrl}?attempt=${attempt}`
  let timer: ReturnType<typeof setTimeout> | undefined
  const stopTimer = (): void => clearTimeout(timer)
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      abandonedImports.set(entryUrl, attempt + 1)
      reject(new Error(`The view did not finish loading in ${IMPORT_TIMEOUT_MS / 1000} seconds`))
    }, IMPORT_TIMEOUT_MS)
  })
  signal?.addEventListener('abort', stopTimer, { once: true })
  try {
    return await Promise.race([importPluginChatViewModule(url), timeout])
  } finally {
    stopTimer()
    signal?.removeEventListener('abort', stopTimer)
  }
}

/**
 * Checks an approved view against this window's kit, then imports it. A view whose kit major or
 * required names aren't here is never imported, and one that doesn't finish loading in ten seconds
 * fails. `signal` says nothing waits for the view any more. Never throws.
 */
export async function loadPluginChatView(
  entry: ReadyPluginChatView,
  signal?: AbortSignal
): Promise<LoadedPluginChatView> {
  const { entryUrl, requires } = entry.view
  try {
    const shortfall = await chatViewKitShortfall(entry.kitMajor, requires)
    if (shortfall !== null) {
      return failure('contract-unsupported', shortfall)
    }
    const known = loaded.get(entryUrl)
    if (known) {
      return { ok: true, ChatView: known }
    }
    const module = await importWithinLimit(entryUrl, signal)
    if (
      typeof module !== 'object' ||
      module === null ||
      !('chatViewKit' in module) ||
      module.chatViewKit !== entry.kitMajor ||
      !('ChatView' in module) ||
      !isComponent(module.ChatView)
    ) {
      return failure('load-error', `The view does not export a chat-view@${entry.kitMajor} view`)
    }
    loaded.set(entryUrl, module.ChatView)
    return { ok: true, ChatView: module.ChatView }
  } catch (error) {
    return failure('load-error', error instanceof Error ? error.message : String(error))
  }
}

type HeldStyle = { link: HTMLLinkElement; count: number; loaded: Promise<void> }

const styles = new Map<string, HeldStyle>()

function addStyle(url: string): HeldStyle {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = url
  link.dataset.pluginChatView = ''
  const ready = new Promise<void>((resolve, reject) => {
    link.addEventListener('load', () => resolve(), { once: true })
    link.addEventListener('error', () => reject(new Error(`Stylesheet failed to load: ${url}`)), {
      once: true
    })
  })
  // A tab can close before anyone waits on it; the holder that does wait still sees the failure.
  ready.catch(() => undefined)
  document.head.append(link)
  return { link, count: 0, loaded: ready }
}

/** Keeps a view's stylesheet in the document until every holder has released it. */
export function holdPluginChatViewStyle(url: string): { loaded: Promise<void>; release(): void } {
  const style = styles.get(url) ?? addStyle(url)
  styles.set(url, style)
  style.count += 1
  let released = false
  return {
    loaded: style.loaded,
    release: () => {
      if (released) {
        return
      }
      released = true
      style.count -= 1
      if (style.count === 0) {
        style.link.remove()
        styles.delete(url)
      }
    }
  }
}
