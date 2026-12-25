// What undoing Pi's edits would do to each file right now, and a digest of everything that answer
// rests on. Nothing here writes: a preview shows it, and applying works it out again to compare.

import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { mapWithConcurrency } from '../../../../shared/map-with-concurrency'
import type { TurnUndoPreviewFile } from '../../../../shared/turn-undo'
import { sameContents } from '../../../pi/harness-bridge/edit-explanation'
import { replayableEdits, type EditReplay } from '../../../pi/harness-bridge/edit-replay'
import type { EditVersions, SavedEdit } from '../../../pi/harness-bridge/edit-versions'
import type { DiskChange, DiskFile } from '../revert/revert-disk-file'
import type { RevertFilePlan } from '../revert/revert-file-plan'
import { locateRevertFile, type RevertLocation } from '../revert/revert-path-guard'
import { decodeRevertText, withoutByteOrderMark } from '../revert/revert-text-form'
import type { RevertFile } from '../revert/turn-revert-targets'
import {
  holdWindows,
  planHeldFile,
  readRevertFiles,
  windowPaths,
  type HeldWindows,
  type WindowHoldDeps,
  type WindowPath
} from '../revert/window-held-files'
import { movedOnReason, preventedReason } from './turn-undo-reasons'

/** What the windows hold is merged where the files are, so it doesn't rule out a replay. */
const NOTHING_UNSAVED = { texts: [], silentPaths: [], combinedDiffPaths: [] }

/** Each file reads its saved versions, and may run git to merge. */
const FILES_AT_ONCE = 8

type TurnUndoPlanDeps = WindowHoldDeps & {
  versions: Pick<EditVersions, 'ofTurn'>
  now: () => number
}

type TurnUndoRequest = {
  sessionId: string
  turnId: string
  /** Every file Pi edited when null. */
  paths: readonly string[] | null
  /** Files an earlier undo already took back. */
  undone: ReadonlySet<string>
  /** The folder the chat's agent runs in. */
  folder: string
}

export type TurnUndoPlan = {
  /** The folder with its links followed. */
  root: string
  files: TurnUndoPreviewFile[]
  plans: RevertFilePlan[]
  changes: DiskChange[]
  /** What each file to be changed was read as. */
  disk: ReadonlyMap<string, DiskFile>
  digest: string
  held: HeldWindows
  /** When the windows were asked, which is when their hold began. */
  heldSince: number
  nameOf: WindowPath
}

type ReadyFile = {
  path: string
  location: RevertLocation
  edits: SavedEdit[]
  target: RevertFile
  created: boolean
}
type Considered = ReadyFile | TurnUndoPreviewFile

const isReady = (file: Considered): file is ReadyFile => 'target' in file

const sha256 = (value: Buffer | string): string => createHash('sha256').update(value).digest('hex')

const textOf = (bytes: Buffer | null): string | null =>
  bytes === null ? '' : decodeRevertText(bytes)

function targetOf(
  path: string,
  location: RevertLocation,
  { edits }: Extract<EditReplay, { state: 'ready' }>
): RevertFile | 'created-changed' | null {
  const [first, last] = [edits[0], edits.at(-1)]
  if (!first || !last) {
    return null
  }
  const isUnbroken = edits.every(
    ({ before }, index) => index === 0 || sameContents(before, edits[index - 1]?.after ?? null)
  )
  if (first.before === null) {
    // Someone else's lines are in a file only Pi's edits could account for.
    return isUnbroken
      ? {
          path,
          location,
          kind: 'delete-created',
          left: { stored: last.after, checkedOut: last.after, executable: false }
        }
      : 'created-changed'
  }
  const taken = isUnbroken ? [{ before: first.before, after: last.after }] : edits.toReversed()
  const steps = taken.flatMap(({ before, after }) => {
    const [base, theirs] = [textOf(after), textOf(before)]
    return base === null || theirs === null ? [] : [{ base, theirs }]
  })
  return steps.length === taken.length ? { path, location, kind: 'edits', steps } : null
}

async function consider(
  { versions, workspaceId }: TurnUndoPlanDeps,
  { sessionId, turnId, folder }: TurnUndoRequest,
  root: string,
  path: string
): Promise<Considered> {
  const leftAlone = (reason: TurnUndoPreviewFile['reason']): TurnUndoPreviewFile => ({
    path,
    outcome: 'left-alone',
    ...(reason ? { reason } : {})
  })
  const replay = await replayableEdits(
    versions,
    {
      session: sessionId,
      turnId,
      path,
      workspace: { id: workspaceId, folder },
      unsaved: NOTHING_UNSAVED
    },
    new AbortController().signal
  )
  if (replay.state === 'prevented') {
    return leftAlone(preventedReason(replay))
  }
  const location = await locateRevertFile(root, path)
  const target = location && targetOf(path, location, replay)
  if (!location || !target) {
    return leftAlone('unsupported')
  }
  return target === 'created-changed'
    ? { ...leftAlone(target), created: true }
    : { path, location, edits: replay.edits, target, created: replay.edits[0]?.before === null }
}

/** Whether the file or a window holds anything Pi's last edit didn't leave. */
function hasLaterEdits(
  { edits }: ReadyFile,
  disk: DiskFile | undefined,
  texts: readonly { text: string }[]
): boolean {
  const left = edits.at(-1)?.after ?? null
  const leftText = withoutByteOrderMark(left?.toString('utf8') ?? '')
  return (
    (disk?.kind === 'file' && !sameContents(disk.bytes, left)) ||
    edits.some(
      ({ before }, index) => index > 0 && !sameContents(before, edits[index - 1]?.after ?? null)
    ) ||
    texts.some(({ text }) => withoutByteOrderMark(text) !== leftText)
  )
}

function shownFile(
  file: ReadyFile,
  plan: RevertFilePlan,
  disk: DiskFile | undefined,
  texts: readonly { text: string }[]
): TurnUndoPreviewFile {
  const { path, created } = file
  const isMissing = disk?.kind === 'missing'
  if (plan.state === 'left-alone') {
    return {
      path,
      outcome: 'left-alone',
      reason: movedOnReason(plan.reason, { created, isMissing }),
      ...(created ? { created } : {})
    }
  }
  if (plan.changes.length === 0) {
    return { path, outcome: 'left-alone', reason: 'already-gone' }
  }
  return {
    path,
    outcome: 'undo',
    ...(created ? { created } : {}),
    ...(!created && hasLaterEdits(file, disk, texts) ? { keepsLaterEdits: true } : {})
  }
}

/** Everything the answer about one file rests on, by content, so any change to it shows. */
function basisOf(
  shown: TurnUndoPreviewFile,
  file: Considered,
  disk: DiskFile | undefined,
  texts: readonly { text: string }[]
): unknown {
  return [
    shown,
    isReady(file)
      ? file.edits.map(({ callId, before, after }) => [
          callId,
          before && sha256(before),
          sha256(after)
        ])
      : null,
    disk?.kind === 'file' ? [disk.mode, sha256(disk.bytes)] : (disk?.kind ?? null),
    texts.map(({ text }) => sha256(text)).sort()
  ]
}

/** Works out one undo. The windows hold their saves until `held.release` is called; a throw lets
 *  them go. Null when the folder can't be reached or the turn has no saved edits. */
export async function planTurnUndo(
  deps: TurnUndoPlanDeps,
  request: TurnUndoRequest
): Promise<TurnUndoPlan | null> {
  const root = await realpath(request.folder).catch(() => null)
  if (root === null) {
    return null
  }
  const { sessionId, turnId, paths, undone } = request
  const saved = new Set(deps.versions.ofTurn(sessionId, turnId).map(({ path }) => path))
  const wanted = [...saved].filter((path) => !undone.has(path) && (!paths || paths.includes(path)))
  if (wanted.length === 0) {
    return null
  }
  const considered = await mapWithConcurrency(wanted, FILES_AT_ONCE, (path) =>
    consider(deps, request, root, path)
  )
  const nameOf = await windowPaths(deps.workspaceRoot)
  const locations = considered.flatMap((file) => (isReady(file) ? [file.location] : []))
  const heldSince = deps.now()
  const held = await holdWindows(deps, locations, nameOf)
  try {
    const disk = await readRevertFiles(locations)
    const planned = await mapWithConcurrency(considered, FILES_AT_ONCE, async (file) => {
      if (!isReady(file)) {
        return { shown: file, plan: null, basis: basisOf(file, file, undefined, []) }
      }
      const found = disk.get(file.location.absolute)
      const name = nameOf(file.location)
      const texts = held.texts.filter(({ path }) => path === name)
      const plan = await planHeldFile(deps, file.target, disk, held, nameOf)
      const shown = shownFile(file, plan, found, texts)
      return { shown, plan, basis: basisOf(shown, file, found, texts) }
    })
    const plans = planned.flatMap(({ plan }) => (plan ? [plan] : []))
    return {
      root,
      files: planned.map(({ shown }) => shown),
      plans,
      changes: plans.flatMap((plan) => (plan.state === 'reverted' ? plan.changes : [])),
      disk,
      digest: sha256(JSON.stringify([turnId, planned.map(({ basis }) => basis)])),
      held,
      heldSince,
      nameOf
    }
  } catch (error) {
    await held.release([], [])
    throw error
  }
}
