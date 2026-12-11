import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import {
  codexHistoryThreadId,
  codexPhysicalRolloutId,
  isCodexHistoryId,
  readCodexRolloutReferenceMetadata
} from './codex-rollout-reference-metadata'
import { isCodexSessionRolloutFileName } from './codex-session-file-listing'

type HistoryScope = Readonly<{ hostId: string; accountId: string; historyId: string }>
type HistoryThread = HistoryScope & { threadId: string }
type ReferenceObservation =
  | { status: 'preserve'; reason: 'references'; descendants: ReadonlySet<string> }
  | {
      status: 'preserve'
      reason: 'scope-mismatch' | 'changed' | 'incomplete' | 'thread-unobserved'
    }
  | { status: 'no-reference-observed' }

const MAX_ENTRIES = 100_000
const HISTORY_DIRECTORIES = ['sessions', 'archived_sessions']

/** The owner supplies an exact scope and canonical home, not a search order of fallback homes.
 * This is a read-only observation: even a stable negative cannot exclude a writer or a new fork.
 */
export async function readCodexHistoryReferenceIndex(
  input: HistoryScope & { homePath: string; signal?: AbortSignal }
): Promise<{ inspect(thread: HistoryThread): ReferenceObservation }> {
  const { hostId, accountId, historyId, homePath, signal } = input
  const seen = new Set<string>()
  const children = new Map<string, Set<string>>()
  const forksByBase = new Map<string, Set<string>>()
  const rolloutOwners = new Map<string, string>()
  const versions = new Map<string, BigIntStats | undefined>()
  const linkedFiles = new Map<string, { names: bigint; links: bigint }>()
  let complete = true
  let changed = false
  let entries = 0

  async function indexRollout(path: string, name: string, version: BigIntStats): Promise<void> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!sameVersion(version, await file.stat({ bigint: true }))) {
        changed = true
        return
      }
      const metadata = await readCodexRolloutReferenceMetadata(file, path.endsWith('.zst'), signal)
      if (!metadata) {
        complete = false
        return
      }
      if (version.nlink > 1n) {
        const key = `${version.dev}:${version.ino}`
        const aliases = linkedFiles.get(key) ?? { names: 0n, links: version.nlink }
        aliases.names++
        linkedFiles.set(key, aliases)
      }
      seen.add(metadata.threadId)
      const rolloutId = codexPhysicalRolloutId(name)
      if (rolloutId) {
        const previousOwner = rolloutOwners.get(rolloutId)
        if (previousOwner && previousOwner !== metadata.threadId) {
          complete = false
        } else {
          rolloutOwners.set(rolloutId, metadata.threadId)
        }
      }
      if (metadata.historyBaseId) {
        if (!rolloutId || metadata.historyBaseId === rolloutId) {
          complete = false
        } else {
          addReference(forksByBase, metadata.historyBaseId, metadata.threadId)
        }
      }
      for (const parent of metadata.parents) {
        addReference(children, parent, metadata.threadId)
      }
    } finally {
      await file.close()
    }
  }

  async function scanHome(): Promise<void> {
    if (!isAbsolute(homePath) || (await realpath(homePath)) !== resolve(homePath)) {
      complete = false
      return
    }
    const home = await lstat(homePath, { bigint: true })
    if (!home.isDirectory()) {
      complete = false
      return
    }
    versions.set(homePath, home)
    const directories = HISTORY_DIRECTORIES.map((directory) => join(homePath, directory))
    while (directories.length > 0) {
      signal?.throwIfAborted()
      const directory = directories.pop()!
      const before = await historyPathVersion(directory)
      if (versions.has(directory) && !sameVersion(versions.get(directory), before)) {
        changed = true
        continue
      }
      versions.set(directory, before)
      if (!before) {
        continue
      }
      if (!before.isDirectory()) {
        complete = false
        continue
      }
      try {
        for await (const entry of await opendir(directory)) {
          signal?.throwIfAborted()
          if (++entries > MAX_ENTRIES) {
            complete = false
            return
          }
          const path = join(directory, entry.name)
          if (entry.isDirectory()) {
            // Record the listing's identity before processing any later directory.
            const version = await historyPathVersion(path)
            if (!version?.isDirectory()) {
              changed = true
              continue
            }
            versions.set(path, version)
            directories.push(path)
          } else if (entry.isSymbolicLink()) {
            complete = false
          } else if (isCodexSessionRolloutFileName(entry.name)) {
            const version = await historyPathVersion(path)
            if (!version || entry.isFile() !== version.isFile()) {
              changed = true
              continue
            }
            versions.set(path, version)
            if (version.isFile() && version.ino !== 0n) {
              try {
                await indexRollout(path, entry.name, version)
              } catch (error) {
                signal?.throwIfAborted()
                changed ||= isDefinitiveAbsence(error)
                complete = false
              }
            } else {
              complete = false
            }
          }
        }
      } catch (error) {
        signal?.throwIfAborted()
        changed ||= isDefinitiveAbsence(error)
        complete = false
      }
    }
  }

  if ([hostId, accountId, historyId].every(isCodexHistoryId)) {
    try {
      signal?.throwIfAborted()
      await scanHome()
      for (const [path, version] of versions) {
        signal?.throwIfAborted()
        if (!sameVersion(version, await historyPathVersion(path))) {
          changed = true
          break
        }
      }
    } catch {
      signal?.throwIfAborted()
      complete = false
    }
  } else {
    complete = false
  }
  for (const aliases of linkedFiles.values()) {
    if (aliases.names !== aliases.links) {
      complete = false
      break
    }
  }

  // Reverts keep the thread ID but give the new physical rollout a distinct ID.
  for (const [base, forks] of forksByBase) {
    const threadId = rolloutOwners.get(base)
    if (!threadId) {
      complete = false
    }
    for (const fork of forks) {
      if (fork !== threadId) {
        addReference(children, threadId ?? base, fork)
      }
    }
  }

  return {
    inspect(thread) {
      if (
        thread.hostId !== hostId ||
        thread.accountId !== accountId ||
        thread.historyId !== historyId
      ) {
        return { status: 'preserve', reason: 'scope-mismatch' }
      }
      if (changed) {
        return { status: 'preserve', reason: 'changed' }
      }
      const threadId = codexHistoryThreadId(thread.threadId)
      const direct = children.get(threadId)
      if (direct) {
        return {
          status: 'preserve',
          reason: 'references',
          descendants: descendantsOf(threadId, direct, children)
        }
      }
      if (!complete) {
        return { status: 'preserve', reason: 'incomplete' }
      }
      return seen.has(threadId)
        ? { status: 'no-reference-observed' }
        : { status: 'preserve', reason: 'thread-unobserved' }
    }
  }
}

function addReference(index: Map<string, Set<string>>, parent: string, child: string): void {
  const direct = index.get(parent)
  if (direct) {
    direct.add(child)
  } else {
    index.set(parent, new Set([child]))
  }
}

async function historyPathVersion(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
}

function sameVersion(a: BigIntStats | undefined, b: BigIntStats | undefined): boolean {
  return a && b
    ? a.dev === b.dev &&
        a.ino === b.ino &&
        a.mode === b.mode &&
        a.size === b.size &&
        a.nlink === b.nlink &&
        a.mtimeNs === b.mtimeNs &&
        a.ctimeNs === b.ctimeNs
    : a === b
}

function descendantsOf(
  threadId: string,
  direct: ReadonlySet<string>,
  children: ReadonlyMap<string, ReadonlySet<string>>
): ReadonlySet<string> {
  const visited = new Set([threadId, ...direct])
  for (const id of visited) {
    for (const child of children.get(id) ?? []) {
      visited.add(child)
    }
  }
  visited.delete(threadId)
  return visited
}
