import { isPathInsideOrEqual } from './cross-platform-path'

/** Where a notebook's new `.venv` goes: the workspace root when the notebook is inside it, else beside it. */
export function notebookVenvParent(notebookPath: string, rootPath: string | null): string {
  if (rootPath && isPathInsideOrEqual(rootPath, notebookPath)) {
    return rootPath
  }
  // A notebook at the filesystem root keeps the root's `/`.
  return notebookPath.slice(0, notebookPath.lastIndexOf('/')) || '/'
}

/** Path segments from a venv's folder to its interpreter. */
export function venvInterpreterSegments(): string[] {
  return ['bin', 'python']
}
