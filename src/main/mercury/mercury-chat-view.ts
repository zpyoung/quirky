// The rows one Mercury chat shows and the viewers watching it. Viewers come and go without the
// owner hearing of it: closing a window detaches its viewer and nothing else.

import type { MercuryChatItem, MercuryChatUpdate } from './mercury-chat-projection'
import type { MercuryChatViewer } from './mercury-chat-contract'

const MAX_VIEW_ITEMS = 2048

export class MercuryChatView {
  private readonly viewers = new Set<MercuryChatViewer>()
  private readonly items = new Map<string, MercuryChatItem>()

  subscribe(viewer: MercuryChatViewer): () => void {
    this.viewers.add(viewer)
    return () => this.viewers.delete(viewer)
  }

  /** The latest revision of each row, oldest first, for a viewer that joins late. */
  rows(): MercuryChatItem[] {
    return [...this.items.values()]
  }

  publish(updates: readonly MercuryChatUpdate[]): void {
    if (updates.length === 0) {
      return
    }
    for (const update of updates) {
      if (update.kind === 'item') {
        this.items.delete(update.item.itemId)
        this.items.set(update.item.itemId, update.item)
      }
    }
    while (this.items.size > MAX_VIEW_ITEMS) {
      const oldest = this.items.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.items.delete(oldest)
    }
    for (const viewer of Array.from(this.viewers)) {
      try {
        viewer([...updates])
      } catch (error) {
        console.warn(
          '[mercury] a chat viewer failed:',
          error instanceof Error ? error.message : error
        )
      }
    }
  }
}
