// What a turn's card says about undoing Pi's own edits: which files Pi's edit tools changed, which of
// those are proven, and, after an undo, what became of each.

import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type {
  AgentJournalTurnChangesItem,
  TurnChangesFile
} from '../../../../shared/agent-session-journal-v1-items'
import type { TurnUndoOutcome } from '../../../../shared/turn-undo'
import type { TurnUndoCard, TurnUndoCardFile } from '../../../../shared/turn-undo-card'
import type { TurnChangesReview } from '../../../../shared/turn-changes-review'
import { gitExecFileAsync } from '../../../git/runner'
import { sameContents, type FileContents } from '../../../pi/harness-bridge/edit-explanation'
import type { EditVersions, FileEdits } from '../../../pi/harness-bridge/edit-versions'
import type { StructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import { readTreeVersion } from '../revert/turn-tree-version'
import { unprovenReason } from './turn-undo-reasons'

/** A call whose end got lost is judged a moment after the turn's own end. */
const JUDGING_MS = 1_000
const JUDGING_STEP_MS = 50

type TurnUndoCardTurn = {
  sessionId: string
  turnId: string
  /** The folder the agent ran in. */
  folder: string
  /** The turn's own trees; null where git has none. */
  trees: { fromTree: string; toTree: string } | null
  /** What the card lists. */
  files: readonly TurnChangesFile[]
  /** The files the turn's edit tools named, as the card would name them. */
  edited: readonly TurnChangesFile[]
}

const isUnjudged = (file: FileEdits): boolean =>
  file.state === 'review-only' && file.reason === 'no-version'

async function judgedEdits(
  versions: Pick<EditVersions, 'ofTurn'>,
  { sessionId, turnId }: TurnUndoCardTurn
): Promise<FileEdits[]> {
  let found = versions.ofTurn(sessionId, turnId)
  for (let waited = 0; waited < JUDGING_MS && found.some(isUnjudged); waited += JUDGING_STEP_MS) {
    await delay(JUDGING_STEP_MS)
    found = versions.ofTurn(sessionId, turnId)
  }
  return found
}

const TREE_ENTRY = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/

async function blobIds(
  folder: string,
  tree: string,
  paths: readonly string[]
): Promise<Map<string, string>> {
  const { stdout } = await gitExecFileAsync(['ls-tree', '-z', tree, '--', ...paths], {
    cwd: folder,
    env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' }
  })
  return new Map(
    stdout.split('\0').flatMap((entry): [string, string][] => {
      const [, id, path] = TREE_ENTRY.exec(entry) ?? []
      return id && path ? [[path, id]] : []
    })
  )
}

function blobId(bytes: Buffer, like: string): string {
  return createHash(like.length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex')
}

/** The proven files whose turn began or ended with something Pi's edits don't account for. */
async function filesOthersChanged(
  folder: string,
  { fromTree, toTree }: { fromTree: string; toTree: string },
  proven: readonly Extract<FileEdits, { state: 'proven' }>[]
): Promise<Set<string>> {
  const others = new Set<string>()
  if (proven.length === 0) {
    return others
  }
  const paths = proven.map(({ path }) => path)
  let prefix: string | null = null
  const holds = async (
    tree: string,
    ids: ReadonlyMap<string, string>,
    path: string,
    contents: FileContents
  ): Promise<boolean> => {
    const id = ids.get(path)
    if (id === undefined || contents === null) {
      return id === undefined && contents === null
    }
    if (id === blobId(contents, id)) {
      return true
    }
    // git may store the file with other line endings than the checkout has
    prefix ??= (
      await gitExecFileAsync(['rev-parse', '--show-prefix'], { cwd: folder })
    ).stdout.trimEnd()
    const version = await readTreeVersion(folder, tree, prefix, path)
    return version !== null && sameContents(version.checkedOut, contents)
  }
  const [from, to] = [await blobIds(folder, fromTree, paths), await blobIds(folder, toTree, paths)]
  for (const { path, edits } of proven) {
    const isOnlyPi =
      (await holds(fromTree, from, path, edits[0]?.before ?? null)) &&
      (await holds(toTree, to, path, edits.at(-1)?.after ?? null))
    if (!isOnlyPi) {
      others.add(path)
    }
  }
  return others
}

/** What the card doesn't list and still holds nothing of the turn: a file git has as it was, or one
 *  made and removed again. A file git ignores is in neither tree, so only disk can tell. */
async function leftNothing(
  folder: string,
  { fromTree, toTree }: { fromTree: string; toTree: string },
  unlisted: readonly string[]
): Promise<Set<string>> {
  if (unlisted.length === 0) {
    return new Set()
  }
  const from = await blobIds(folder, fromTree, unlisted)
  const to = await blobIds(folder, toTree, unlisted)
  const nothing = new Set<string>()
  for (const path of unlisted) {
    const isGone = async () => (await lstat(join(folder, path)).catch(() => null)) === null
    if (from.get(path) === to.get(path) && (to.has(path) || (await isGone()))) {
      nothing.add(path)
    }
  }
  return nothing
}

/** Undefined when Pi's edit tools changed nothing that is still different. */
async function turnUndoCard(
  versions: Pick<EditVersions, 'ofTurn'>,
  turn: TurnUndoCardTurn
): Promise<TurnUndoCard | undefined> {
  const judged = await judgedEdits(versions, turn)
  const listed = new Set(turn.files.map(({ path }) => path))
  const unlisted = judged.flatMap((file) =>
    listed.has(file.path) || (file.state === 'review-only' && file.reason === 'outside-workspace')
      ? []
      : [file.path]
  )
  const nothing = turn.trees && (await leftNothing(turn.folder, turn.trees, unlisted))
  const saved = nothing ? judged.filter(({ path }) => !nothing.has(path)) : judged
  const proven = saved.flatMap((file) =>
    file.state === 'proven' &&
    !sameContents(file.edits[0]?.before ?? null, file.edits.at(-1)?.after ?? null)
      ? [file]
      : []
  )
  const others = turn.trees
    ? await filesOthersChanged(
        turn.folder,
        turn.trees,
        proven.filter(({ path }) => listed.has(path))
      )
    : new Set<string>()
  const files: TurnUndoCardFile[] = proven.map(({ path, othersBetween }) => ({
    path,
    state: 'proven',
    ...(othersBetween || others.has(path) ? { alsoChanged: true } : {})
  }))
  for (const file of saved) {
    if (file.state !== 'proven') {
      const reason = file.state === 'expired' ? 'expired' : unprovenReason(file.reason)
      files.push({ path: file.path, state: 'unproven', reason })
    }
  }
  const known = new Set(saved.map(({ path }) => path))
  for (const { path } of turn.edited) {
    if (!known.has(path) && listed.has(path)) {
      const reason = isAbsolute(path) ? 'outside-workspace' : 'not-saved'
      files.push({ path, state: 'unproven', reason })
    }
  }
  return files.length === 0 ? undefined : { files }
}

export type ReviewWithUndo = (
  review: TurnChangesReview,
  turn: TurnUndoCardTurn
) => Promise<TurnChangesReview>

/** The card itself matters more than its Undo, so a failure here leaves the review as it was. */
export function createReviewWithUndo(
  versions: Pick<EditVersions, 'ofTurn'>,
  logger: () => Pick<StructuredAgentSessionLogger, 'warn'>
): ReviewWithUndo {
  return async (review, turn) => {
    try {
      const undo = await turnUndoCard(versions, turn)
      return undo ? { ...review, undo } : review
    } catch (error) {
      logger().warn('reading what the edit tools changed in a turn failed', {
        scope: 'turn-undo',
        sessionId: turn.sessionId,
        turnId: turn.turnId,
        error
      })
      return review
    }
  }
}

/** The turn's card with what an undo did to each file; null when it has no place for it. */
export function turnChangesWithUndo(
  body: AgentJournalTurnChangesItem,
  outcomes: readonly TurnUndoOutcome[]
): AgentJournalTurnChangesItem | null {
  const { review } = body
  if (!review?.undo) {
    return null
  }
  const byPath = new Map(outcomes.map((outcome) => [outcome.path, outcome]))
  const files = review.undo.files.map((file): TurnUndoCardFile => {
    const outcome = byPath.get(file.path)
    if (!outcome || file.state === 'undone' || file.state === 'unproven') {
      return file
    }
    const { reason: _earlier, ...rest } = file
    return { ...rest, state: outcome.state, ...(outcome.reason ? { reason: outcome.reason } : {}) }
  })
  // An older client reads only `reverted`, which says that nothing of the file's change is left.
  const whole = files.flatMap(({ path, state, alsoChanged }) =>
    state === 'undone' && !alsoChanged ? [path] : []
  )
  return {
    ...body,
    review: {
      ...review,
      reverted: [...new Set([...review.reverted, ...whole])],
      undo: { files }
    }
  }
}
