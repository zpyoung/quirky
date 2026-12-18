import { watch, type FSWatcher } from 'node:fs'
import {
  LocalModuleRootLostError,
  rescan,
  verifyLocalModuleRoot,
  type LocalModuleSelection
} from './selection'

const COALESCE_MS = 40
const ROOT_CHECK_MS = 1_000

type Root = Pick<LocalModuleSelection, 'root' | 'rootIdentity'>
type PathMatcher = (id: string) => 'selected' | 'ancestor' | undefined
type Changed = (selection?: LocalModuleSelection) => void

type Subscription = {
  selection: LocalModuleSelection
  match: PathMatcher
  changed: Changed
  dirty: boolean
  scanning: boolean
  timer?: NodeJS.Timeout
}

export type LocalModuleRootWatch = {
  subscribe(selection: LocalModuleSelection, match: PathMatcher, changed: Changed): () => void
  dispose(): void
}

function selectionChanged(previous: LocalModuleSelection, next: LocalModuleSelection): boolean {
  return (
    previous.files.length !== next.files.length ||
    next.files.some(({ id, stamp, bytes, identity }, index) => {
      const old = previous.files[index]
      return (
        !old ||
        old.id !== id ||
        old.stamp !== stamp ||
        old.bytes !== bytes ||
        old.identity.dev !== identity.dev ||
        old.identity.ino !== identity.ino
      )
    })
  )
}

export function watchLocalModuleRoot(
  root: Root,
  lost: (error: LocalModuleRootLostError) => void
): LocalModuleRootWatch {
  const subscriptions = new Set<Subscription>()
  let closed = false
  let checking = false
  let watcher: FSWatcher
  let identityTimer: NodeJS.Timeout

  function schedule(subscription: Subscription): void {
    if (
      !subscriptions.has(subscription) ||
      !subscription.dirty ||
      subscription.scanning ||
      subscription.timer !== undefined
    ) {
      return
    }
    subscription.timer = setTimeout(() => void refresh(subscription), COALESCE_MS)
    subscription.timer.unref()
  }

  async function refresh(subscription: Subscription): Promise<void> {
    subscription.timer = undefined
    subscription.dirty = false
    subscription.scanning = true
    try {
      let next: LocalModuleSelection
      try {
        next = await rescan(subscription.selection)
      } catch (error) {
        if (error instanceof LocalModuleRootLostError) {
          revoke(error)
        } else if (subscriptions.has(subscription)) {
          subscription.changed()
        }
        return
      }
      if (subscriptions.has(subscription) && selectionChanged(subscription.selection, next)) {
        subscription.selection = next
        subscription.changed(next)
      }
    } finally {
      subscription.scanning = false
      schedule(subscription)
    }
  }

  function dispose(): void {
    if (closed) {
      return
    }
    closed = true
    clearInterval(identityTimer)
    for (const { timer } of subscriptions) {
      clearTimeout(timer)
    }
    subscriptions.clear()
    watcher.close()
  }

  function revoke(error: LocalModuleRootLostError): void {
    if (!closed) {
      dispose()
      lost(error)
    }
  }

  async function checkIdentity(): Promise<void> {
    if (closed || checking) {
      return
    }
    checking = true
    try {
      await verifyLocalModuleRoot(root)
    } catch (error) {
      revoke(
        error instanceof LocalModuleRootLostError
          ? error
          : new LocalModuleRootLostError(root.root, error)
      )
    } finally {
      checking = false
    }
  }

  try {
    watcher = watch(root.root, { recursive: true, persistent: false }, (event, name) => {
      for (const subscription of subscriptions) {
        const match = name ? subscription.match(name) : undefined
        if (!name || match === 'selected' || (event === 'rename' && match === 'ancestor')) {
          subscription.dirty = true
          schedule(subscription)
        }
      }
    })
  } catch (error) {
    throw new LocalModuleRootLostError(root.root, error)
  }
  watcher.on('error', (error) => revoke(new LocalModuleRootLostError(root.root, error)))
  watcher.on('close', () => {
    if (!closed) {
      revoke(new LocalModuleRootLostError(root.root))
    }
  })
  // A path can be replaced without an event on the inode the watcher follows.
  identityTimer = setInterval(() => void checkIdentity(), ROOT_CHECK_MS)
  identityTimer.unref()
  void checkIdentity()

  return {
    subscribe(selection, match, changed) {
      const subscription: Subscription = {
        selection,
        match,
        changed,
        dirty: false,
        scanning: false
      }
      subscriptions.add(subscription)
      return () => {
        subscriptions.delete(subscription)
        clearTimeout(subscription.timer)
      }
    },
    dispose
  }
}
