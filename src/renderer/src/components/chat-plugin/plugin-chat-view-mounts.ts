import { readPluginChatViewApi } from '@/lib/plugin-chat-view-directory'

const held = new Map<string, { fingerprint: string; count: number }>()

async function report(): Promise<void> {
  const api = readPluginChatViewApi()
  if (!api) {
    throw new Error('Plugin chat views are only available in the desktop app')
  }
  await api.setMountedChatViews(
    [...held].map(([viewKey, { fingerprint }]) => ({ viewKey, fingerprint }))
  )
}

/** Counts a view as mounted until released, so main can turn it off if this window freezes.
 *  `reported` settles once main knows; the view must not run before it. */
export function holdPluginChatViewMount(
  viewKey: string,
  fingerprint: string
): { reported: Promise<void>; release(): void } {
  held.set(viewKey, { fingerprint, count: (held.get(viewKey)?.count ?? 0) + 1 })
  let released = false
  return {
    reported: report(),
    release: () => {
      const entry = held.get(viewKey)
      if (released || !entry) {
        return
      }
      released = true
      if (entry.count > 1) {
        held.set(viewKey, { ...entry, count: entry.count - 1 })
        return
      }
      held.delete(viewKey)
      void report().catch((error: unknown) =>
        console.warn('[plugins] failed to report chat views:', error)
      )
    }
  }
}
