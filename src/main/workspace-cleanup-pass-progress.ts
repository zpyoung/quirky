import {
  readSidecarSnapshot,
  sidecarSnapshotFile,
  writeSidecarSnapshot
} from './sidecar-snapshot-file'

const FILE_NAME = 'quirky-workspace-cleanup-progress.json'
const INITIAL_GIT_TARGETS = 32

/** One pass budgets 32 inventory checks and 32 fresh deletion checks. */
export class WorkspaceCleanupPassProgress {
  private rechecksRemaining = INITIAL_GIT_TARGETS
  private cursor: string | null

  private constructor(
    private readonly file: string,
    cursor: string | null
  ) {
    this.cursor = cursor
  }

  static async open(directory: string): Promise<WorkspaceCleanupPassProgress> {
    const file = sidecarSnapshotFile(directory, FILE_NAME)
    const saved = await readSidecarSnapshot(file)
    return new WorkspaceCleanupPassProgress(file, typeof saved === 'string' ? saved : null)
  }

  selectInitial(groups: string[][]): string[] {
    const ordered = groups
      .map((group) => ({ key: group.sort()[0]!, group }))
      .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
    const cursor = this.cursor
    const start = cursor === null ? 0 : ordered.findIndex(({ key }) => key > cursor)
    const selected: string[] = []
    for (let index = Math.max(start, 0); index < ordered.length; index++) {
      const { key, group } = ordered[index]
      if (group.length <= INITIAL_GIT_TARGETS) {
        if (selected.length + group.length > INITIAL_GIT_TARGETS) {
          break
        }
        for (const id of group) {
          selected.push(id)
        }
      }
      this.cursor = index === ordered.length - 1 ? null : key
    }
    return selected
  }

  takeRecheck(targets: string[]): string[] {
    if (targets.length > this.rechecksRemaining) {
      return []
    }
    this.rechecksRemaining -= targets.length
    return targets
  }

  /** After a completed pass; an interrupted pass can safely read its page again. */
  async save(): Promise<void> {
    await writeSidecarSnapshot(this.file, this.cursor)
  }
}
