import type { AppState } from '../types'
import type { OpenFile } from './editor/types/open-file'

type OpenFileInput = Omit<OpenFile, 'id' | 'isDirty'>
type OpenFileOptions = Parameters<AppState['openFile']>[1]

/** A file of the harness repo (`/repo`, worktree `wt-1`), without an open mode. */
export function repoPath(relativePath: string, patch: Partial<OpenFile> = {}) {
  return {
    filePath: `/repo/${relativePath}`,
    relativePath,
    worktreeId: 'wt-1',
    language: relativePath.endsWith('.md') ? 'markdown' : 'typescript',
    ...patch
  }
}

export function repoFile(relativePath: string, patch: Partial<OpenFile> = {}): OpenFileInput {
  return { mode: 'edit', ...repoPath(relativePath, patch) }
}

export function openRepoFile(
  store: { getState: () => Pick<AppState, 'openFile'> },
  relativePath: string,
  patch?: Partial<OpenFile>,
  options?: OpenFileOptions
): string {
  return store.getState().openFile(repoFile(relativePath, patch), options)
}

/** An already-open clean edit tab, for tests that seed `openFiles` directly. */
export function editorTab(id: string, patch: Partial<OpenFile> = {}): OpenFile {
  return { id, isDirty: false, ...repoFile('a.ts'), ...patch }
}
