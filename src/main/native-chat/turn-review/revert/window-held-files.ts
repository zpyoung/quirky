// The files of one revert or undo while the open windows hold their saves of them: what disk and the
// windows hold, what each file would become, and telling the windows what was written.

import { realpath } from 'node:fs/promises'
import { relativePathInsideRoot } from '../../../../shared/cross-platform-path'
import type { UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import type { StructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import { signFileVersion } from '../unsaved-text/file-version-signature'
import { readRevertFile, type DiskChange, type DiskFile } from './revert-disk-file'
import { planRevertFile, type RevertFilePlan, type UnsavedTextUpdate } from './revert-file-plan'
import type { RevertLocation } from './revert-path-guard'
import { locationsOfRevertFile, type RevertFile } from './turn-revert-targets'

/** A window holds its saves for ten seconds from being asked. */
export const HOLD_BUDGET_MS = 8_000

export type WindowHoldDeps = {
  gateway: Pick<UnsavedTextGateway, 'collect'>
  /** The id the windows' editor tabs carry, and the folder it covers. */
  workspaceId: string
  workspaceRoot: string | null
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
}

/** How the windows name a file. */
export type WindowPath = (location: RevertLocation) => string

export type HeldWindows = Awaited<ReturnType<UnsavedTextGateway['collect']>>

export async function windowPaths(workspaceRoot: string | null): Promise<WindowPath> {
  const root =
    workspaceRoot === null ? null : await realpath(workspaceRoot).catch(() => workspaceRoot)
  return ({ absolute }) =>
    (root === null ? null : relativePathInsideRoot(root, absolute)) || absolute
}

/** Asks the windows for the files' unsaved text. Only the first `release` reaches them. */
export async function holdWindows(
  { gateway, workspaceId, logger }: WindowHoldDeps,
  locations: readonly RevertLocation[],
  nameOf: WindowPath
): Promise<HeldWindows> {
  const collected = await gateway.collect({ workspaceId, paths: locations.map(nameOf) })
  let released = false
  return {
    ...collected,
    release: async (updates, writes) => {
      if (released) {
        return
      }
      released = true
      // the files are already as they will stay; a window that misses this sees a disk conflict
      await collected.release(updates, writes).catch((error: unknown) => {
        logger.warn('releasing windows after a revert failed', { scope: 'turn-revert', error })
      })
    }
  }
}

export async function readRevertFiles(
  locations: readonly RevertLocation[]
): Promise<Map<string, DiskFile>> {
  const read = new Map<string, DiskFile>()
  for (const location of locations) {
    read.set(location.absolute, await readRevertFile(location))
  }
  return read
}

export async function planHeldFile(
  { logger }: Pick<WindowHoldDeps, 'logger'>,
  file: RevertFile,
  disk: ReadonlyMap<string, DiskFile>,
  held: HeldWindows,
  nameOf: WindowPath
): Promise<RevertFilePlan> {
  const names = locationsOfRevertFile(file).map(nameOf)
  if (names.some((name) => held.combinedDiffPaths.includes(name))) {
    return { state: 'left-alone', reason: 'combined-diff-unsaved' }
  }
  if (names.some((name) => held.silentPaths.includes(name))) {
    return { state: 'left-alone', reason: 'window-silent' }
  }
  try {
    return await planRevertFile(file, {
      disk: ({ absolute }) => disk.get(absolute)!,
      unsaved: (location) => held.texts.filter((entry) => entry.path === nameOf(location))
    })
  } catch (error) {
    logger.warn('working out a file revert failed', {
      scope: 'turn-revert',
      path: file.path,
      error
    })
    return { state: 'left-alone' }
  }
}

/** Lets the windows go, telling them of the changes that stay on disk. */
export function releaseWithWrites(
  held: HeldWindows,
  plans: readonly RevertFilePlan[],
  changes: readonly DiskChange[],
  nameOf: WindowPath
): Promise<void> {
  const stayed = new Set(changes.map((change) => change.file.absolute))
  const updates = plans
    .flatMap((plan) => (plan.state === 'reverted' ? plan.updates : []))
    .filter((update: UnsavedTextUpdate) => stayed.has(update.location.absolute))
    .map(({ clientId, location, expected, text }) => ({
      clientId,
      path: nameOf(location),
      expected,
      text
    }))
  return held.release(
    updates,
    changes.map((change) => ({
      path: nameOf(change.file),
      before: change.kind === 'create' ? null : signFileVersion(change.before),
      after: change.kind === 'remove' ? null : signFileVersion(change.after)
    }))
  )
}
