import { realpath } from 'node:fs/promises'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { editorTabFile } from '../../shared/workspace-layout/workspace-layout-editor-tab-file'
import type { WorkspaceLayout } from '../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceFile } from './plugin-workspace-tabs'

/** Little enough that an inspection and this still fit in the time a preset waits. */
const LINK_CHECK_MS = 1000

/**
 * Each file under the path of the open tab that shows it, because that tab can show it through a
 * symbolic link. It keeps its own path when no tab does, or when the disk doesn't answer in time.
 */
export async function filesAsShown(
  workspace: WorkspaceLayout | undefined,
  files: WorkspaceFile[]
): Promise<Map<WorkspaceFile, WorkspaceFile>> {
  const shown = (workspace?.tabs ?? []).flatMap((tab) => {
    const file = workspace && tab.kind === 'editor' && editorTabFile(workspace, tab.entityId)
    return file && !file.runtimeEnvironmentId ? [file.filePath] : []
  })
  const known = new Map<string, Promise<string | null>>()
  const realPathOf = (path: string) => {
    const real = known.get(path) ?? withTimeout<string | null>(realpath(path), LINK_CHECK_MS, null)
    known.set(path, real)
    return real
  }
  const asShown = async (file: WorkspaceFile): Promise<WorkspaceFile> => {
    if (shown.length === 0 || shown.includes(file.absolutePath)) {
      return file
    }
    const [own, ...others] = await Promise.all([file.absolutePath, ...shown].map(realPathOf))
    const absolutePath = own ? shown[others.indexOf(own)] : undefined
    return absolutePath === undefined ? file : { ...file, absolutePath }
  }
  return new Map(await Promise.all(files.map(async (file) => [file, await asShown(file)] as const)))
}
