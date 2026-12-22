// Why: every recursive host delete Quirky performs (worktrees, terminal history, quarantined recovery
// generations) hits Electron's asar shim, which strands any tree holding a `*.asar` (see
// `asar-transparent-fs`), so one helper exists so no call site forgets it.
import { rm } from './asar-transparent-fs'
import { describeRemovalFailure } from './host-tree-removal-failure'

/** Recursively remove a host directory tree. */
export async function removeHostTree(targetPath: string): Promise<void> {
  try {
    await rm(targetPath, { recursive: true, force: true })
  } catch (error) {
    throw describeRemovalFailure(error)
  }
}
