import { randomBytes } from 'node:crypto'
import type { ResourceViewContent } from './resource-view-reading'

export const RESOURCE_VIEW_DRAFT_LIMITS = { perPlugin: 8, ttlMs: 24 * 60 * 60_000 } as const

/** Where the owner sees a preview, besides Saved views. */
export type ResourceViewCard = { close: () => Promise<void> }
export type ResourceViewDraft = {
  viewId: string
  pluginKey: string
  projectKey: string
  content: ResourceViewContent
  isSample: boolean
  /** The saved revision that this proposes to replace. */
  baseRevision: number | null
  /** New for every proposal, so a review of one never saves another. */
  nonce: string
  expiresAt: number
  card: ResourceViewCard | null
}

/** Previews that nobody approved yet. They live in memory only and are gone after a restart. */
export class ResourceViewDrafts {
  private readonly drafts = new Map<string, ResourceViewDraft>()

  propose(draft: Omit<ResourceViewDraft, 'nonce' | 'expiresAt' | 'card'>): ResourceViewDraft {
    this.drop(this.drafts.get(draft.viewId))
    const siblings = this.of(draft.projectKey).filter(
      ({ pluginKey }) => pluginKey === draft.pluginKey
    )
    siblings
      .slice(0, Math.max(0, siblings.length + 1 - RESOURCE_VIEW_DRAFT_LIMITS.perPlugin))
      .forEach((oldest) => this.drop(oldest))
    const proposed: ResourceViewDraft = {
      ...draft,
      nonce: randomBytes(16).toString('base64url'),
      expiresAt: Date.now() + RESOURCE_VIEW_DRAFT_LIMITS.ttlMs,
      card: null
    }
    this.drafts.set(draft.viewId, proposed)
    return proposed
  }

  /** Oldest first. */
  of(projectKey: string): ResourceViewDraft[] {
    const now = Date.now()
    for (const draft of this.drafts.values()) {
      if (draft.expiresAt <= now) {
        this.drop(draft)
      }
    }
    return [...this.drafts.values()].filter((draft) => draft.projectKey === projectKey)
  }

  find(projectKey: string, viewId: string): ResourceViewDraft | undefined {
    return this.of(projectKey).find((draft) => draft.viewId === viewId)
  }

  isCurrent(draft: ResourceViewDraft): boolean {
    return this.drafts.get(draft.viewId) === draft
  }

  /** The owner decided, so the chat keeps the card of what was saved. */
  settle(draft: ResourceViewDraft): void {
    if (this.isCurrent(draft)) {
      this.drafts.delete(draft.viewId)
    }
  }

  drop(draft: ResourceViewDraft | undefined): void {
    if (draft && this.isCurrent(draft)) {
      this.drafts.delete(draft.viewId)
      void draft.card?.close()
    }
  }

  dropPlugin(pluginKey: string): void {
    for (const draft of this.drafts.values()) {
      if (draft.pluginKey === pluginKey) {
        this.drop(draft)
      }
    }
  }
}
