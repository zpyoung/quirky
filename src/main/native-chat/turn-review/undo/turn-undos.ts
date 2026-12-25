// The undos of Pi's edits on one host: what one would do, doing exactly that and only once, and
// putting back one that an exit cut short.

import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import type { TurnChangesWriter, UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import type {
  TurnUndoOutcome,
  TurnUndoPreview,
  TurnUndoRefusal,
  TurnUndoResult
} from '../../../../shared/turn-undo'
import type { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import type { StructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import {
  backedUpChange,
  putBackChanges,
  sha256OfBackup,
  writeBackedUpChanges,
  type BackedUpChange
} from '../revert/backed-up-changes'
import { sameDiskFile } from '../revert/revert-disk-file'
import { HOLD_BUDGET_MS, readRevertFiles, releaseWithWrites } from '../revert/window-held-files'
import { planTurnUndo, type TurnUndoPlan } from './turn-undo-plan'
import { resultOfUndo, type StoredTurnUndo, type TurnUndoRecords } from './turn-undo-records'

const PREVIEWS_KEPT = 200

export type TurnUndoWorkspace = {
  id: string
  /** The folder the chat's agent runs in. */
  folder: string
  /** The folder the workspace's editor tabs name files from. */
  root: string | null
}

type TurnUndosDeps = {
  versions: Pick<EditVersions, 'ofTurn'>
  records: TurnUndoRecords
  workspace(sessionId: string): Promise<TurnUndoWorkspace | null>
  /** Without a way to ask the windows, writing could lose what one of them holds. */
  gateway(): Pick<UnsavedTextGateway, 'collect'> | undefined
  /** The one guard every file restore on this host takes. */
  fence<T>(sessionId: string, folder: string, task: () => Promise<T>): Promise<T>
  otherWriters(folder: string, sessionId: string): Promise<TurnChangesWriter[]>
  /** Owes the agent a word on files an undo changed, or left changed. */
  owe(
    undo: Pick<StoredTurnUndo, 'sessionId' | 'operationId'>,
    change: 'undone' | 'left-by-failed-undo',
    paths: readonly string[]
  ): void
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
  now?: () => number
}

type ShownPreview = {
  sessionId: string
  turnId: string
  paths: readonly string[] | null
  digest: string
}

/** Pi's edits in these files are gone already, by the turn's own card. */
type CardUndone = { undone: ReadonlySet<string> }

type Ready = {
  gateway: Pick<UnsavedTextGateway, 'collect'>
  workspace: TurnUndoWorkspace
}

const refused = (reason: TurnUndoRefusal): { ok: false; reason: TurnUndoRefusal } => ({
  ok: false,
  reason
})

export class TurnUndos {
  private readonly previews = new Map<string, ShownPreview>()
  /** Undos this process is writing, which only look interrupted. */
  private readonly writing = new Set<number>()
  private settling: Promise<void> = Promise.resolve()

  constructor(private readonly deps: TurnUndosDeps) {}

  /** What undoing the turn, or only `paths`, would do to each file now. */
  async preview(
    sessionId: string,
    {
      turnId,
      undone,
      paths = null
    }: CardUndone & { turnId: string; paths?: readonly string[] | null }
  ): Promise<TurnUndoPreview> {
    await this.settleInterrupted()
    const ready = await this.ready(sessionId)
    if ('ok' in ready) {
      return ready
    }
    const plan = await this.plan(ready, { sessionId, turnId, paths, undone })
    if (!plan) {
      return refused('gone')
    }
    // Only looked at: the windows may save again.
    await plan.held.release([], [])
    const previewId = plan.changes.length === 0 ? null : randomUUID()
    if (previewId) {
      this.previews.set(previewId, { sessionId, turnId, paths, digest: plan.digest })
      for (const oldest of [...this.previews.keys()].slice(0, -PREVIEWS_KEPT)) {
        this.previews.delete(oldest)
      }
    }
    return {
      ok: true,
      previewId,
      files: plan.files,
      otherWriters: await this.deps.otherWriters(ready.workspace.folder, sessionId)
    }
  }

  /**
   * Does what one preview showed, if that still holds, all of it or nothing. The same operation or
   * the same preview asked for again gets the first answer. `working` says the chat's agent runs.
   */
  async undo(
    sessionId: string,
    request: CardUndone & {
      turnId: string
      previewId: string
      operationId: string
      working: () => boolean
    }
  ): Promise<TurnUndoResult> {
    await this.settleInterrupted()
    const { turnId, previewId, operationId, working, undone } = request
    const { records } = this.deps
    const known =
      records.byOperation(sessionId, operationId) ?? records.doneFromPreview(sessionId, previewId)
    if (known) {
      return resultOfUndo(known)
    }
    const shown = this.previews.get(previewId)
    // A refusal ends the preview, so the request arriving once more can't act on it later.
    this.previews.delete(previewId)
    if (!shown || shown.sessionId !== sessionId || shown.turnId !== turnId) {
      return refused('changed')
    }
    const ready = await this.ready(sessionId)
    if ('ok' in ready) {
      return ready
    }
    if (working()) {
      return refused('busy')
    }
    const { folder } = ready.workspace
    return this.deps.fence(sessionId, folder, async () => {
      if (working()) {
        return refused('busy')
      }
      const plan = await this.plan(ready, { ...shown, undone })
      if (!plan) {
        return refused('changed')
      }
      try {
        if (plan.digest !== shown.digest || !(await this.stillHolds(plan))) {
          return refused('changed')
        }
        if (this.now() - plan.heldSince > HOLD_BUDGET_MS) {
          return refused('too-slow')
        }
        const result = await this.write(plan, { sessionId, turnId, previewId, operationId })
        if (!result.ok) {
          // Every file is back, so the same preview can be tried again.
          this.previews.set(previewId, shown)
        }
        return result
      } finally {
        await plan.held.release([], [])
      }
    })
  }

  /** What a request that already ran was told; null when it changed nothing. */
  answerOf(sessionId: string, operationId: string): TurnUndoResult | null {
    const known = this.deps.records.byOperation(sessionId, operationId)
    return known && known.state !== 'applying' ? resultOfUndo(known) : null
  }

  /** Puts back every undo that was still writing when Quirky stopped. One whose folder can't be
   *  reached waits for the next call. */
  settleInterrupted(): Promise<void> {
    const warn = (sessionId: string | undefined, error: unknown) =>
      this.deps.logger.warn('putting back an interrupted undo failed', {
        scope: 'turn-undo',
        ...(sessionId === undefined ? {} : { sessionId }),
        error
      })
    this.settling = this.settling
      .then(async () => {
        for (const undo of this.deps.records.applying().toReversed()) {
          if (!this.writing.has(undo.id)) {
            await this.settle(undo).catch((error: unknown) => warn(undo.sessionId, error))
          }
        }
      })
      .catch((error: unknown) => warn(undefined, error))
    return this.settling
  }

  private async settle(undo: StoredTurnUndo): Promise<void> {
    const { records } = this.deps
    if ((await realpath(undo.folder).catch(() => null)) === null) {
      return
    }
    await this.deps.fence(undo.sessionId, undo.folder, async () => {
      // One that was still being written when it was listed has ended by now.
      if (records.byOperation(undo.sessionId, undo.operationId)?.state !== 'applying') {
        return
      }
      const read = records.readBackup(undo.id)
      const differs = await putBackChanges(undo.folder, undo.changes, read)
      records.putBack(undo.id, { reason: 'interrupted', differs }, () =>
        this.deps.owe(undo, 'left-by-failed-undo', differs)
      )
    })
  }

  private async ready(sessionId: string): Promise<Ready | ReturnType<typeof refused>> {
    const gateway = this.deps.gateway()
    const workspace = await this.deps.workspace(sessionId)
    if (!workspace) {
      return refused('gone')
    }
    // One left over still holds files half changed.
    const isUnsettled = this.deps.records
      .applying()
      .some(({ id, sessionId: chat }) => chat === sessionId && !this.writing.has(id))
    return gateway && this.deps.records.canWrite() && !isUnsettled
      ? { gateway, workspace }
      : refused('unavailable')
  }

  private plan(
    { gateway, workspace }: Ready,
    { sessionId, turnId, paths, undone }: Omit<ShownPreview, 'digest'> & CardUndone
  ): Promise<TurnUndoPlan | null> {
    const { versions, records, logger } = this.deps
    return planTurnUndo(
      {
        gateway,
        workspaceId: workspace.id,
        workspaceRoot: workspace.root,
        logger,
        versions,
        now: () => this.now()
      },
      {
        sessionId,
        turnId,
        paths,
        undone: new Set([...undone, ...records.undonePaths(sessionId, turnId)]),
        folder: workspace.folder
      }
    )
  }

  /** Merging takes a moment, in which a save can land. */
  private async stillHolds({ changes, disk }: TurnUndoPlan): Promise<boolean> {
    const now = await readRevertFiles(changes.map(({ file }) => file))
    return [...now].every(([path, file]) => {
      const planned = disk.get(path)
      return planned !== undefined && sameDiskFile(planned, file)
    })
  }

  private async write(
    plan: TurnUndoPlan,
    request: { sessionId: string; turnId: string; previewId: string; operationId: string }
  ): Promise<TurnUndoResult> {
    const { records, logger } = this.deps
    const backups = new Map<string, Buffer>()
    const recorded: BackedUpChange[] = []
    for (const change of plan.changes) {
      recorded.push(
        await backedUpChange(change, (bytes) => {
          const name = sha256OfBackup(bytes)
          backups.set(name, bytes)
          return name
        })
      )
    }
    const files = plan.files.map(({ path, outcome, reason }): TurnUndoOutcome =>
      outcome === 'undo'
        ? { path, state: 'undone' }
        : { path, state: 'left-alone', ...(reason ? { reason } : {}) }
    )
    const { root, changes } = plan
    let id: number
    try {
      id = records.begin({ ...request, folder: root, changes: recorded, files }, backups)
    } catch (error) {
      logger.warn('storing an undo before writing it failed', { scope: 'turn-undo', error })
      return refused('unavailable')
    }
    this.writing.add(id)
    try {
      const written = await writeBackedUpChanges(root, changes, recorded, records.readBackup(id))
      if (written.state === 'written') {
        const paths = changes.map(({ file }) => file.path)
        records.finish(id, () => this.deps.owe(request, 'undone', paths))
        await releaseWithWrites(plan.held, plan.plans, changes, plan.nameOf)
        return { ok: true, files }
      }
      const { path, why, differs, displaced } = written
      logger.warn('an undo was put back', { scope: 'turn-undo', path, why })
      const failure = {
        reason: 'write-failed' as const,
        path,
        differs: [...new Set([...differs, ...displaced])]
      }
      records.putBack(id, failure, () =>
        this.deps.owe(request, 'left-by-failed-undo', failure.differs)
      )
      return {
        ok: false,
        reason: failure.reason,
        path,
        ...(failure.differs.length > 0 ? { differs: failure.differs } : {})
      }
    } finally {
      this.writing.delete(id)
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }
}
