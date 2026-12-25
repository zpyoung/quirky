import { useAppStore } from '@/store'
import { normalizeTagName } from '../../../../../shared/worktree-tags/worktree-tag-types'
import { useWorkspaceViewWindowStore } from './workspace-view-window-store'

/** Points every filter on a renamed tag at its new name: saved views, unsaved edits, and All. */
export function renameTagInViews(name: string, newName: string): void {
  const oldKey = normalizeTagName(name)
  const newKey = normalizeTagName(newName)
  if (oldKey === newKey) {
    return
  }
  const uses = (tags: readonly string[] | undefined): boolean =>
    tags?.some((tag) => normalizeTagName(tag) === oldKey) === true
  const renamed = (tags: readonly string[]): string[] => [
    ...new Set(tags.map((tag) => (normalizeTagName(tag) === oldKey ? newKey : tag)))
  ]
  const store = useAppStore.getState()
  if (store.savedWorkspaceViews.some((view) => uses(view.filters.tags))) {
    store.setSavedWorkspaceViews(
      store.savedWorkspaceViews.map((view) =>
        uses(view.filters.tags)
          ? { ...view, filters: { ...view.filters, tags: renamed(view.filters.tags) } }
          : view
      )
    )
  }
  if (uses(store.workspaceTagFilter)) {
    store.setWorkspaceTagFilter(renamed(store.workspaceTagFilter))
  }
  const { drafts, setDraft } = useWorkspaceViewWindowStore.getState()
  for (const [viewId, draft] of Object.entries(drafts)) {
    if (draft?.filters && uses(draft.filters.tags)) {
      const filters = { ...draft.filters, tags: renamed(draft.filters.tags) }
      setDraft(viewId, { ...draft, filters })
    }
  }
}
