// One revert of a turn's files: hold the windows, read, merge, check nothing moved, write, and put
// everything back if a write fails. Every collect is released exactly once.

import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { relativePathInsideRoot } from '../../../../shared/cross-platform-path'
import type {
  FileOutcome,
  TurnRevertTarget,
  UnsavedTextGateway
} from '../../../../shared/turn-changes-review'
import type { StructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import { signFileVersion } from '../unsaved-text/file-version-signature'
import {
  applyDiskChange,
  readRevertFile,
  sameDiskFile,
  undoOfDiskChange,
  type DiskChange,
  type DiskChangeResult,
  type DiskFile
} from './revert-disk-file'
import { planRevertFile, type RevertFilePlan, type UnsavedTextUpdate } from './revert-file-plan'
import type { RevertLocation } from './revert-path-guard'
import {
  isRevertFile,
  locationsOfRevertFile,
  prepareRevertTargets,
  type PreparedRevertTarget,
  type RevertFile,
  type TurnRevertSource
} from './turn-revert-targets'

// a window holds its saves for ten seconds from being asked
const HOLD_BUDGET_MS = 8_000
const RESTARTS = 3

export type TurnRevertFilesDeps = {
  gateway: Pick<UnsavedTextGateway, 'collect'>
  /** The id the windows' editor tabs carry, and the folder it covers. */
  workspaceId: string
  workspaceRoot: string | null
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
  now?: () => number
}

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

type Collected = Awaited<ReturnType<UnsavedTextGateway['collect']>>

type Attempt = {
  files: readonly RevertFile[]
  locations: readonly RevertLocation[]
  nameOf: (location: RevertLocation) => string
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
  const root =
    deps.workspaceRoot === null
      ? null
      : await realpath(deps.workspaceRoot).catch(() => deps.workspaceRoot)
  const nameOf = ({ absolute }: RevertLocation): string =>
    (root === null ? null : relativePathInsideRoot(root, absolute)) || absolute
  for (let restarts = 0; ; restarts += 1) {
    const last = restarts === RESTARTS
    const done = await attempt(deps, { files, locations, nameOf, last })
    if (done !== 'restart') {
      return done.ok ? resultOf(prepared, done.planned, done.applied, reverted) : done
    }
  }
}

async function readAll(locations: readonly RevertLocation[]): Promise<Map<string, DiskFile>> {
  const read = new Map<string, DiskFile>()
  for (const location of locations) {
    read.set(location.absolute, await readRevertFile(location))
  }
  return read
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
  const collected = await deps.gateway.collect({
    workspaceId: deps.workspaceId,
    paths: locations.map(nameOf)
  })
  let released = false
  const release: Collected['release'] = async (updates, writes) => {
    if (released) {
      return
    }
    released = true
    // the files are already as they will stay; a window that misses this sees a disk conflict
    await collected.release(updates, writes).catch((error: unknown) => {
      deps.logger.warn('releasing windows after a revert failed', { scope: 'turn-revert', error })
    })
  }
  try {
    const disk = await readAll(locations)
    const planned: Planned[] = []
    for (const file of files) {
      planned.push({ file, plan: await planFile(deps, file, disk, collected, nameOf) })
    }
    const used = planned.flatMap(({ file, plan }) =>
      plan.state === 'reverted' ? locationsOfRevertFile(file) : []
    )
    const reread = await readAll(used)
    const moved = new Set(
      [...reread]
        .filter(([path, file]) => !sameDiskFile(disk.get(path)!, file))
        .map(([path]) => path)
    )
    const late = now() - started > HOLD_BUDGET_MS
    if ((moved.size > 0 || (late && used.length > 0)) && !last) {
      await release([], [])
      return 'restart'
    }
    for (const entry of planned) {
      const stale = locationsOfRevertFile(entry.file).some(({ absolute }) => moved.has(absolute))
      if (entry.plan.state === 'reverted' && (late || stale)) {
        entry.plan = { state: 'left-alone', reason: 'changed-since' }
      }
    }
    return await write(deps, planned, nameOf, release)
  } finally {
    await release([], [])
  }
}

async function planFile(
  deps: TurnRevertFilesDeps,
  file: RevertFile,
  disk: ReadonlyMap<string, DiskFile>,
  collected: Collected,
  nameOf: Attempt['nameOf']
): Promise<RevertFilePlan> {
  const names = locationsOfRevertFile(file).map(nameOf)
  if (names.some((name) => collected.combinedDiffPaths.includes(name))) {
    return { state: 'left-alone', reason: 'combined-diff-unsaved' }
  }
  if (names.some((name) => collected.silentPaths.includes(name))) {
    return { state: 'left-alone', reason: 'window-silent' }
  }
  try {
    return await planRevertFile(file, {
      disk: ({ absolute }) => disk.get(absolute)!,
      unsaved: (location) => collected.texts.filter((entry) => entry.path === nameOf(location))
    })
  } catch (error) {
    deps.logger.warn('working out a file revert failed', {
      scope: 'turn-revert',
      path: file.path,
      error
    })
    return { state: 'left-alone' }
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
  nameOf: Attempt['nameOf'],
  release: Collected['release']
): Promise<
  | { ok: true; planned: Planned[]; applied: DiskChange[] }
  | Extract<TurnRevertFilesResult, { ok: false }>
> {
  const applied: DiskChange[] = []
  /** Tells the windows about the changes that stay on disk. */
  const releaseFor = (changes: readonly DiskChange[]) => {
    const stayed = new Set(changes.map((change) => change.file.absolute))
    const updates = planned
      .flatMap(({ plan }) => (plan.state === 'reverted' ? plan.updates : []))
      .filter((update: UnsavedTextUpdate) => stayed.has(update.location.absolute))
      .map(({ clientId, location, expected, text }) => ({
        clientId,
        path: nameOf(location),
        expected,
        text
      }))
    return release(
      updates,
      changes.map((change) => ({
        path: nameOf(change.file),
        before: change.kind === 'create' ? null : signFileVersion(change.before),
        after: change.kind === 'remove' ? null : signFileVersion(change.after)
      }))
    )
  }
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
