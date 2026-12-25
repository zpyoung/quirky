// One revert of a turn's files: hold the windows, read, merge, check nothing moved, write, and put
// everything back if a write fails. Every collect is released exactly once.

import { basename, dirname, join } from 'node:path'
import type { FileOutcome, TurnRevertTarget } from '../../../../shared/turn-changes-review'
import {
  applyDiskChange,
  sameDiskFile,
  undoOfDiskChange,
  type DiskChange,
  type DiskChangeResult
} from './revert-disk-file'
import type { RevertFilePlan } from './revert-file-plan'
import type { RevertLocation } from './revert-path-guard'
import {
  isRevertFile,
  locationsOfRevertFile,
  prepareRevertTargets,
  type PreparedRevertTarget,
  type RevertFile,
  type TurnRevertSource
} from './turn-revert-targets'
import {
  HOLD_BUDGET_MS,
  holdWindows,
  planHeldFile,
  readRevertFiles,
  releaseWithWrites,
  windowPaths,
  type HeldWindows,
  type WindowHoldDeps,
  type WindowPath
} from './window-held-files'

const RESTARTS = 3

export type TurnRevertFilesDeps = WindowHoldDeps & { now?: () => number }

export type TurnRevertFilesResult =
  | {
      ok: true
      files: FileOutcome[]
      /** Files changed on disk, as the turn names them. */
      written: string[]
      /** What to add to the card's `review.reverted`. */
      record: string[]
    }
  | { ok: false; reason: 'write-failed'; differs: string[] }

type Planned = { file: RevertFile; plan: RevertFilePlan }

type Attempt = {
  files: readonly RevertFile[]
  locations: readonly RevertLocation[]
  nameOf: WindowPath
  last: boolean
}

export async function revertTurnFiles(
  deps: TurnRevertFilesDeps,
  source: TurnRevertSource,
  targets: readonly TurnRevertTarget[],
  reverted: ReadonlySet<string>
): Promise<TurnRevertFilesResult> {
  const prepared = await prepareRevertTargets(source, targets, (path, error) =>
    deps.logger.warn('preparing a file for revert failed', { scope: 'turn-revert', path, error })
  )
  const files = prepared.filter(isRevertFile)
  if (files.length === 0) {
    return resultOf(prepared, [], [], reverted)
  }
  const locations = files.flatMap(locationsOfRevertFile)
  const nameOf = await windowPaths(deps.workspaceRoot)
  for (let restarts = 0; ; restarts += 1) {
    const last = restarts === RESTARTS
    const done = await attempt(deps, { files, locations, nameOf, last })
    if (done !== 'restart') {
      return done.ok ? resultOf(prepared, done.planned, done.applied, reverted) : done
    }
  }
}

async function attempt(
  deps: TurnRevertFilesDeps,
  { files, locations, nameOf, last }: Attempt
): Promise<
  | 'restart'
  | { ok: true; planned: Planned[]; applied: DiskChange[] }
  | Extract<TurnRevertFilesResult, { ok: false }>
> {
  const now = deps.now ?? Date.now
  const started = now()
  const held = await holdWindows(deps, locations, nameOf)
  try {
    const disk = await readRevertFiles(locations)
    const planned: Planned[] = []
    for (const file of files) {
      planned.push({ file, plan: await planHeldFile(deps, file, disk, held, nameOf) })
    }
    const used = planned.flatMap(({ file, plan }) =>
      plan.state === 'reverted' ? locationsOfRevertFile(file) : []
    )
    const reread = await readRevertFiles(used)
    const moved = new Set(
      [...reread]
        .filter(([path, file]) => !sameDiskFile(disk.get(path)!, file))
        .map(([path]) => path)
    )
    const late = now() - started > HOLD_BUDGET_MS
    if ((moved.size > 0 || (late && used.length > 0)) && !last) {
      await held.release([], [])
      return 'restart'
    }
    for (const entry of planned) {
      const stale = locationsOfRevertFile(entry.file).some(({ absolute }) => moved.has(absolute))
      if (entry.plan.state === 'reverted' && (late || stale)) {
        entry.plan = { state: 'left-alone', reason: 'changed-since' }
      }
    }
    return await write(deps, planned, nameOf, held)
  } finally {
    await held.release([], [])
  }
}

/** The kept copies' names beside their file, as the turn's file list would spell them. */
const displacedNames = ({ file }: DiskChange, displaced: readonly string[]): string[] =>
  displaced.map((held) => join(dirname(file.path), basename(held)))

/** `differs` names files that could not be put back; `kept` the changes of ours still on disk. */
async function putBack(
  deps: TurnRevertFilesDeps,
  changes: readonly DiskChange[]
): Promise<{ differs: string[]; kept: DiskChange[] }> {
  const differs = new Set<string>()
  const kept: DiskChange[] = []
  for (const change of changes.toReversed()) {
    try {
      const result = await applyDiskChange(undoOfDiskChange(change))
      if (result !== 'done') {
        differs.add(change.file.path)
      }
      if (typeof result !== 'string') {
        displacedNames(change, result.displaced).forEach((name) => differs.add(name))
      }
    } catch (error) {
      deps.logger.warn('putting a file back after a failed revert failed', {
        scope: 'turn-revert',
        path: change.file.path,
        error
      })
      differs.add(change.file.path)
      kept.push(change)
    }
  }
  return { differs: [...differs], kept }
}

async function write(
  deps: TurnRevertFilesDeps,
  planned: Planned[],
  nameOf: WindowPath,
  held: HeldWindows
): Promise<
  | { ok: true; planned: Planned[]; applied: DiskChange[] }
  | Extract<TurnRevertFilesResult, { ok: false }>
> {
  const applied: DiskChange[] = []
  /** Tells the windows about the changes that stay on disk. */
  const releaseFor = (changes: readonly DiskChange[]) =>
    releaseWithWrites(
      held,
      planned.map(({ plan }) => plan),
      changes,
      nameOf
    )
  const fail = async (changes: readonly DiskChange[], alsoDiffers: readonly string[] = []) => {
    const { differs, kept } = await putBack(deps, changes)
    await releaseFor(kept)
    return {
      ok: false as const,
      reason: 'write-failed' as const,
      differs: [...new Set([...differs, ...alsoDiffers])]
    }
  }
  for (const entry of planned) {
    if (entry.plan.state !== 'reverted') {
      continue
    }
    const mine: DiskChange[] = []
    for (const change of entry.plan.changes) {
      let result: DiskChangeResult
      try {
        result = await applyDiskChange(change)
      } catch (error) {
        deps.logger.warn('writing a reverted file failed', {
          scope: 'turn-revert',
          path: change.file.path,
          error
        })
        return fail([...applied, ...mine])
      }
      if (result === 'done') {
        mine.push(change)
        continue
      }
      if (typeof result !== 'string') {
        // someone's save is now only under another name, so the failure has to say which
        const names = [change.file.path, ...displacedNames(change, result.displaced)]
        return fail([...applied, ...mine], names)
      }
      // it moved under us, so this file stays as it was
      const undone = await putBack(deps, mine)
      if (undone.differs.length > 0) {
        return fail([...applied, ...mine], undone.differs)
      }
      mine.length = 0
      entry.plan = {
        state: 'left-alone',
        reason: result === 'taken' ? 'path-taken' : 'changed-since'
      }
      break
    }
    applied.push(...mine)
  }
  await releaseFor(applied)
  return { ok: true, planned, applied }
}

/** A hunk revert records its ids, and the path once no change of the file is left. */
function recordOf(file: RevertFile, reverted: ReadonlySet<string>): string[] {
  if (file.kind !== 'hunks') {
    return [file.path]
  }
  const whole = file.allHunkIds.every((id) => reverted.has(id) || file.hunkIds.includes(id))
  return [...file.hunkIds, ...(whole ? [file.path] : [])]
}

function resultOf(
  prepared: readonly PreparedRevertTarget[],
  planned: readonly Planned[],
  applied: readonly DiskChange[],
  reverted: ReadonlySet<string>
): Extract<TurnRevertFilesResult, { ok: true }> {
  const plans = new Map(planned.map(({ file, plan }) => [file.path, plan]))
  const files = prepared.map((target): FileOutcome => {
    const plan = plans.get(target.path)
    if (!plan || plan.state === 'left-alone') {
      const reason = plan?.reason ?? ('refused' in target ? target.refused : undefined)
      return {
        path: target.path,
        state: 'left-alone',
        ...(reason ? { reason } : {}),
        ...(plan?.current === undefined ? {} : { current: plan.current })
      }
    }
    return { path: target.path, state: 'reverted' }
  })
  const record = planned
    .filter(({ plan }) => plan.state === 'reverted')
    .flatMap(({ file }) => recordOf(file, reverted))
  return {
    ok: true,
    files,
    written: [...new Set(applied.map((change) => change.file.path))],
    record: record.filter((id) => !reverted.has(id))
  }
}
