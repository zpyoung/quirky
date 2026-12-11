import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Store } from './persistence'
import { listWorkspaceCleanupOwnedRepos } from './workspace-cleanup-host-evidence'
import { resolveWorkspaceCleanupPolicy } from '../shared/workspace-cleanup-policy'
import type { WorkspaceCleanupProgress } from '../shared/workspace-cleanup-run'
import {
  readSidecarSnapshot,
  sidecarSnapshotFile,
  writeSidecarSnapshot
} from './sidecar-snapshot-file'

const FILE_NAME = 'quirky-workspace-cleanup-progress.json'
const GIT_TARGETS_PER_PHASE = 32
const count = z.number().int().nonnegative()
const checkpoint = z.object({
  cursor: z.string().nullable(),
  progress: z.object({
    generation: z.string(),
    completedAt: count,
    initialChecks: count.max(GIT_TARGETS_PER_PHASE),
    rechecks: count.max(GIT_TARGETS_PER_PHASE),
    deferred: count,
    oversized: count,
    cycleComplete: z.boolean()
  })
})

/** Catalog and policy identity, not removal authority. The profile directory scopes the owner. */
export function workspaceCleanupGeneration(
  directory: string,
  store: Pick<Store, 'getRepos' | 'getSettings'>
): string {
  const settings = store.getSettings()
  const projects = [...listWorkspaceCleanupOwnedRepos(store).values()]
    .map((repo) =>
      JSON.stringify([
        repo.id,
        repo.path,
        repo.addedAt,
        resolveWorkspaceCleanupPolicy(settings, repo)
      ])
    )
    .sort()
  return createHash('sha256')
    .update(JSON.stringify([1, directory, projects]))
    .digest('hex')
}

/** Budget counts target evidence reads, not the Git subprocesses within an individual check. */
export class WorkspaceCleanupPassProgress {
  private initialChecks = 0
  private rechecks = 0
  private recheckSlotsUsed = 0
  private deferred = 0
  private oversized = 0
  private cursor: string | null

  private constructor(
    private readonly file: string,
    private readonly generation: string,
    cursor: string | null,
    readonly lastCompleted: WorkspaceCleanupProgress | undefined
  ) {
    this.cursor = cursor
  }

  static async open(directory: string, generation: string): Promise<WorkspaceCleanupPassProgress> {
    const file = sidecarSnapshotFile(directory, FILE_NAME)
    const saved = checkpoint.safeParse(await readSidecarSnapshot(file))
    const current =
      saved.success && saved.data.progress.generation === generation ? saved.data : undefined
    return new WorkspaceCleanupPassProgress(
      file,
      generation,
      current?.cursor ?? null,
      current?.progress
    )
  }

  selectInitial(groups: string[][]): string[] {
    const ordered = groups
      .filter((group) => {
        if (group.length <= GIT_TARGETS_PER_PHASE) {
          return true
        }
        this.oversized += group.length
        return false
      })
      .map((group) => ({ key: group.sort()[0]!, group }))
      .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
    const cursor = this.cursor
    const start = cursor === null ? 0 : ordered.findIndex(({ key }) => key > cursor)
    const selected: string[] = []
    let index = Math.max(start, 0)
    for (; index < ordered.length; index++) {
      const { key, group } = ordered[index]
      if (selected.length + group.length > GIT_TARGETS_PER_PHASE) {
        break
      }
      selected.push(...group)
      this.cursor = key
    }
    this.deferred = this.oversized
    for (; index < ordered.length; index++) {
      this.deferred += ordered[index].group.length
    }
    if (this.deferred === this.oversized) {
      this.cursor = null
    }
    return selected
  }

  takeRecheck(targets: string[]): string[] {
    if (this.recheckSlotsUsed + targets.length > GIT_TARGETS_PER_PHASE) {
      return []
    }
    this.recheckSlotsUsed += targets.length
    return targets
  }

  noteGitCheck(recheck: boolean): void {
    if (recheck) {
      this.rechecks++
    } else {
      this.initialChecks++
    }
  }

  /** An interrupted pass can safely read its page again; only the completed cursor is durable. */
  async save(completedAt: number): Promise<WorkspaceCleanupProgress> {
    const progress = {
      generation: this.generation,
      completedAt,
      initialChecks: this.initialChecks,
      rechecks: this.rechecks,
      deferred: this.deferred,
      oversized: this.oversized,
      cycleComplete: this.cursor === null
    }
    await writeSidecarSnapshot(this.file, { cursor: this.cursor, progress })
    return progress
  }
}
