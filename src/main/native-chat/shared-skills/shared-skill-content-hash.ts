import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { open } from 'node:fs/promises'

const MAX_SKILL_FILE_BYTES = 256 * 1024
export const MAX_HASHED_SKILL_FILE_BYTES = 8 * 1024 * 1024
const HASH_READ_CHUNK_BYTES = 64 * 1024
const LARGE_SKILL_SCAN_BUDGET = 32 * 1024 * 1024

type SkillFileReader = {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number
  ): Promise<{ bytesRead: number }>
}

type LargeSkillObservation = { observation: Stats; prefixHash: string }

export type SharedSkillFileIdentity = {
  realPath: string
  hash: string
  large?: LargeSkillObservation
}

function unreadableFileHash(path: string, size: number, mtimeMs: number): string {
  return createHash('sha256').update(`${path}\0${size}\0${mtimeMs}`).digest('hex')
}

/** Reads at most one byte past the budget, to detect growth without accepting a prefix as identity. */
export async function hashSkillFileWithinBudget(
  reader: SkillFileReader,
  file: { path: string; size: number; mtimeMs: number },
  budget: number = MAX_HASHED_SKILL_FILE_BYTES
): Promise<string> {
  if (file.size > budget) {
    return unreadableFileHash(file.path, file.size, file.mtimeMs)
  }
  const hash = createHash('sha256')
  const chunk = Buffer.alloc(HASH_READ_CHUNK_BYTES)
  let position = 0
  for (;;) {
    const length = Math.min(chunk.length, budget - position + 1)
    const { bytesRead } = await reader.read(chunk, 0, length, position)
    if (bytesRead === 0) {
      return hash.digest('hex')
    }
    position += bytesRead
    if (position > budget) {
      return unreadableFileHash(file.path, file.size, file.mtimeMs)
    }
    hash.update(chunk.subarray(0, bytesRead))
  }
}

export async function readSharedSkillFile(
  path: string
): Promise<SharedSkillFileIdentity & { head: Buffer }> {
  const handle = await open(path, 'r')
  try {
    const observation = await handle.stat()
    const { size, mtimeMs } = observation
    const buffer = Buffer.alloc(Math.min(size, MAX_SKILL_FILE_BYTES))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const head = buffer.subarray(0, bytesRead)
    return size > MAX_HASHED_SKILL_FILE_BYTES
      ? {
          realPath: path,
          head,
          hash: unreadableFileHash(path, size, mtimeMs),
          large: { observation, prefixHash: createHash('sha256').update(head).digest('hex') }
        }
      : {
          realPath: path,
          head,
          hash: await hashSkillFileWithinBudget(handle, { path, size, mtimeMs })
        }
  } finally {
    await handle.close()
  }
}

function sameFileObservation(left: Stats, right: Stats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  )
}

async function hashLargeSkillCandidate(path: string, observed: Stats): Promise<string | null> {
  try {
    const handle = await open(path, 'r')
    try {
      if (!sameFileObservation(observed, await handle.stat())) {
        return null
      }
      const { size, mtimeMs } = observed
      const hash = await hashSkillFileWithinBudget(handle, { path, size, mtimeMs }, size)
      return sameFileObservation(observed, await handle.stat()) ? hash : null
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** Only potential duplicates get a full read; exhausting the shared budget leaves path identities. */
export async function hashPotentialLargeCopies(
  candidates: readonly SharedSkillFileIdentity[]
): Promise<void> {
  const groups = new Map<string, Map<string, SharedSkillFileIdentity[]>>()
  for (const candidate of candidates) {
    if (!candidate.large) {
      continue
    }
    const { observation, prefixHash } = candidate.large
    const key = `${observation.size}:${prefixHash}`
    const group = groups.get(key) ?? new Map<string, SharedSkillFileIdentity[]>()
    groups.set(key, group)
    const matchingPath = group.get(candidate.realPath) ?? []
    matchingPath.push(candidate)
    group.set(candidate.realPath, matchingPath)
  }
  let remaining = LARGE_SKILL_SCAN_BUDGET
  for (const group of groups.values()) {
    if (group.size < 2) {
      continue
    }
    for (const copies of group.values()) {
      const first = copies[0]
      if (!first?.large) {
        continue
      }
      const { observation: observed } = first.large
      if (observed.size + 1 > remaining) {
        continue
      }
      remaining -= observed.size + 1
      const hash = await hashLargeSkillCandidate(first.realPath, observed)
      if (!hash) {
        continue
      }
      for (const copy of copies) {
        if (copy.large && sameFileObservation(copy.large.observation, observed)) {
          copy.hash = hash
        }
      }
    }
  }
}
