import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolveRealPathSync } from '../../shared/real-path-sync'
import { errorMessage } from './loop-agent-session'
import type { LoopArtifactStore } from './loop-artifact-store'
import type { StoredLoop } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { isLoopFile } from './loop-iteration-evidence'
import {
  manifestDigest,
  readOutputs,
  removeUnsavedOutputs,
  writeOutputs,
  type OutputManifest
} from './loop-output-files'
import type { RaceContents, RaceSetupOutcome, StoredRaceWorkspace } from './loop-race-records'
import type { LoopRaceStore } from './loop-race-store'
import {
  commitOf,
  contentsKey,
  contentsNow,
  isAncestor,
  treeWithoutQuirkyFiles
} from './loop-race-tree'
import type { RaceWorktrees } from './loop-race-worktrees'

const MARKER_PREFIX = 'quirky-race:'

export type RaceWorkspacesDeps = {
  store: Pick<LoopRaceStore, 'addWorkspace' | 'updateWorkspace' | 'workspaces'>
  worktrees: RaceWorktrees
  artifacts: Pick<LoopArtifactStore, 'read'>
  tools: Pick<LoopEvidenceTools, 'snapshotTree' | 'diffTrees'>
  targets(worktreeId: string): Promise<LoopTargets>
}

export type RaceWorkspaceRequest = {
  raceId: string
  loop: Pick<StoredLoop, 'id' | 'name' | 'slug' | 'worktreeId'>
  use: StoredRaceWorkspace['use']
  lane: number | null
  /** Files to start from, on top of `head`. */
  contents: RaceContents
  outputs: OutputManifest | null
  head: string
  /** What setup must come to here, because it did so for the start; null while nobody knows. */
  setup: RaceSetupOutcome | null
  signal: AbortSignal
}

export type OpenedRaceWorkspace = {
  marker: string
  worktreeId: string
  targets: LoopTargets
  setup: RaceSetupOutcome
}

const SETUP_TEXT: Record<RaceSetupOutcome, string> = {
  ran: 'ran',
  none: 'was not there',
  off: 'was skipped'
}

const TIMER_LIMIT_MS = 2 ** 31 - 1

/** `signal`, or `ms` from now, whichever comes first. */
export function endingAfter(ms: number, signal: AbortSignal): AbortSignal {
  const delay = Math.min(TIMER_LIMIT_MS, Math.max(1, Math.round(ms)))
  return AbortSignal.any([signal, AbortSignal.timeout(delay)])
}

/** The worktrees of races, each a fresh copy of one saved state and stored before it is made. */
export class RaceWorkspaces {
  constructor(private readonly deps: RaceWorkspacesDeps) {}

  /**
   * Makes a worktree and proves that it holds exactly the files it was made from once its setup is
   * done. Whatever failed, `marker` names what is left to close.
   */
  async open(
    request: RaceWorkspaceRequest
  ): Promise<
    { ok: true; workspace: OpenedRaceWorkspace } | { ok: false; marker: string; reason: string }
  > {
    const marker = `${MARKER_PREFIX}${request.raceId}:${randomUUID()}`
    try {
      return { ok: true, workspace: await this.make(marker, request) }
    } catch (error) {
      return { ok: false, marker, reason: errorMessage(error) }
    }
  }

  private async make(marker: string, request: RaceWorkspaceRequest): Promise<OpenedRaceWorkspace> {
    const { store, worktrees, targets, tools } = this.deps
    const { raceId, loop, use, lane, contents, signal } = request
    const parent = (await targets(loop.worktreeId)).workspace.workspacePath
    const commit = await commitOf(parent, contents.tree, request.head)
    signal.throwIfAborted()
    store.addWorkspace({ marker, raceId, use, lane, commit })
    const title =
      use === 'worker' ? `worker ${lane}` : lane ? `check of ${lane}` : 'check of the start'
    const created = await worktrees.create({
      parentWorktreeId: loop.worktreeId,
      marker,
      name: `${loop.slug.slice(0, 32)}-race-${use === 'worker' ? `w${lane}` : 'check'}-${marker.slice(-8)}`,
      displayName: `${loop.name}: ${title}`,
      commit
    })
    store.updateWorkspace(marker, {
      worktreeId: created.worktreeId,
      path: created.path,
      state: 'ready'
    })
    if (created.head !== commit) {
      throw new Error('the worktree did not start at the saved files')
    }
    const result = await created.awaitSetup(signal)
    signal.throwIfAborted()
    if ('failed' in result) {
      throw new Error(result.failed)
    }
    if (request.setup !== null && result.ready !== request.setup) {
      throw new Error(
        `its setup ${SETUP_TEXT[result.ready]}, but for the start it ${SETUP_TEXT[request.setup]}`
      )
    }
    const opened = await targets(created.worktreeId)
    const root = opened.workspace.workspacePath
    if (request.outputs) {
      await removeUnsavedOutputs(root, request.outputs)
      const missing = await writeOutputs(root, loop.id, request.outputs, this.deps.artifacts)
      const written = await readOutputs(root, request.outputs.roots)
      if (missing.length > 0 || manifestDigest(written) !== contents.outputs) {
        const names = missing.length > 0 ? missing : request.outputs.roots
        throw new Error(`the named outputs could not be copied there: ${names.join(', ')}`)
      }
    }
    const now = await tools.snapshotTree(opened.workspace)
    if (!now) {
      throw new Error('its files could not be read')
    }
    if ((await treeWithoutQuirkyFiles(root, now.treeId)) !== contents.tree) {
      const stats = await tools.diffTrees(
        { treeId: contents.tree, headSha: null },
        now,
        opened.workspace
      )
      const files = (stats?.files ?? []).filter((path) => !isLoopFile(path))
      throw new Error(`its setup changed files that git keeps: ${files.join(', ') || 'unknown'}`)
    }
    signal.throwIfAborted()
    return { marker, worktreeId: created.worktreeId, targets: opened, setup: result.ready }
  }

  /** Leaves a worktree alone and says why. */
  keep(marker: string, reason: string): void {
    this.deps.store.updateWorkspace(marker, { state: 'kept', keptReason: reason })
  }

  /**
   * Removes a worktree whose files are saved or known to be useless, and whose process is gone. One
   * that no longer looks like the one that was made, or holds other files than were `saved` from it,
   * has somebody's work in it, so it stays.
   */
  async close(
    loop: Pick<StoredLoop, 'worktreeId' | 'config'>,
    row: StoredRaceWorkspace,
    saved: RaceContents | null = null
  ): Promise<void> {
    const { store, worktrees } = this.deps
    if (row.state === 'removed' || row.state === 'kept') {
      return
    }
    try {
      const listed = (await worktrees.list(loop.worktreeId)).filter(
        ({ worktreeId, marker }) =>
          marker === row.marker || (row.worktreeId !== null && worktreeId === row.worktreeId)
      )
      const [found] = listed
      if (!found) {
        const isGone = row.path === null || !existsSync(row.path)
        if (isGone) {
          store.updateWorkspace(row.marker, { state: 'removed' })
        } else {
          this.keep(row.marker, 'Quirky no longer lists it')
        }
        return
      }
      const whyNotOwn = async (): Promise<string | null> =>
        (await this.whyForeign(row, found, saved !== null)) ??
        (saved && (await this.whyUnsaved(loop, row, found, saved)))
      const reason = listed.length > 1 ? 'two worktrees claim to be it' : await whyNotOwn()
      store.updateWorkspace(row.marker, { worktreeId: found.worktreeId, path: found.path })
      if (reason) {
        this.keep(row.marker, reason)
        return
      }
      // removals of one repository queue, so someone can start work here after the check above
      const removed = await worktrees.remove(found.worktreeId, async () => {
        const late = await whyNotOwn()
        if (late) {
          throw new Error(late)
        }
        store.updateWorkspace(row.marker, { state: 'removing' })
      })
      if (removed === 'removed') {
        store.updateWorkspace(row.marker, { state: 'removed' })
      } else if (removed !== 'pending') {
        this.keep(row.marker, removed.kept)
      }
    } catch (error) {
      // the row stays as it is, so the next start of the app tries again
      console.warn('[loops] could not remove a worktree of a race:', error)
    }
  }

  async closeMarked(
    loop: Pick<StoredLoop, 'worktreeId' | 'config'>,
    raceId: string,
    marker: string,
    saved: RaceContents | null = null
  ): Promise<void> {
    const row = this.deps.store.workspaces(raceId).find((candidate) => candidate.marker === marker)
    if (row) {
      await this.close(loop, row, saved)
    }
  }

  private async whyUnsaved(
    loop: Pick<StoredLoop, 'config'>,
    row: StoredRaceWorkspace,
    { worktreeId, path }: { worktreeId: string; path: string },
    saved: RaceContents
  ): Promise<string | null> {
    // a removal that broke off has already deleted some of them
    if (row.state === 'removing' || !existsSync(path)) {
      return null
    }
    const { workspace } = await this.deps.targets(worktreeId)
    const roots = loop.config.checkpoints?.outputs ?? []
    const now = await contentsNow(workspace, this.deps.tools, roots)
    return now && contentsKey(now) === contentsKey(saved)
      ? null
      : 'its files changed after Quirky saved them'
  }

  private async whyForeign(
    row: StoredRaceWorkspace,
    found: { worktreeId: string; path: string; marker: string },
    hasSavedFiles: boolean
  ): Promise<string | null> {
    // agents are told to note their progress in the comment, and saved files show whose work it holds
    const isKnownByFiles = hasSavedFiles && row.worktreeId === found.worktreeId
    if (found.marker !== row.marker && !isKnownByFiles) {
      return 'its comment no longer names this race'
    }
    const real = (path: string): string => resolveRealPathSync(path) ?? path
    if (row.path !== null && real(row.path) !== real(found.path)) {
      return 'it is in another folder now'
    }
    return (await isAncestor(found.path, row.commit)) ? null : 'it is on another commit now'
  }
}
