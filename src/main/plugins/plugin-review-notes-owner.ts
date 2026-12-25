import type { DiffCommentChanges } from '../../shared/diff-comment-changes'
import type { DiffComment } from '../../shared/diff-comment-types'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { ReviewNotesPort } from './plugin-review-notes'

type NoteChanges = { diffCommentChanges: DiffCommentChanges }

/** What the app itself uses to keep review notes, so every window and phone hears of a new one. */
export type ReviewNoteStore = {
  folders: () => Pick<FolderWorkspace, 'id' | 'diffComments'>[]
  updateFolder: (folderWorkspaceId: string, updates: NoteChanges) => Promise<unknown>
  worktree: (selector: string) => Promise<{ diffComments?: DiffComment[] }>
  updateWorktree: (selector: string, updates: NoteChanges) => Promise<unknown>
}

export function reviewNotesOwner(notes: ReviewNoteStore): ReviewNotesPort {
  const folderId = (workspaceId: string) =>
    workspaceId.startsWith('folder:') ? workspaceId.slice('folder:'.length) : null
  const worktreeId = (workspaceId: string) => workspaceId.replace(/^worktree:/, '')
  return {
    async read(workspaceId) {
      const id = folderId(workspaceId)
      if (id !== null) {
        const folder = notes.folders().find((one) => one.id === id)
        return folder ? (folder.diffComments ?? []) : null
      }
      const worktree = await notes.worktree(`id:${worktreeId(workspaceId)}`).catch(() => null)
      return worktree && (worktree.diffComments ?? [])
    },
    async add(workspaceId, note) {
      const id = folderId(workspaceId)
      const changes = (owner: string): NoteChanges => ({
        diffCommentChanges: { upsert: [{ ...note, worktreeId: owner }], remove: [] }
      })
      if (id !== null) {
        return (await notes.updateFolder(id, changes(workspaceId))) !== null
      }
      const worktree = worktreeId(workspaceId)
      try {
        await notes.updateWorktree(`id:${worktree}`, changes(worktree))
        return true
      } catch {
        // The error can name where the worktree was, so the plugin only learns that it is gone.
        return false
      }
    }
  }
}
