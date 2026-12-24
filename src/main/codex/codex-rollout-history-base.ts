import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { asRecord, parseJsonObject } from '../ai-vault/session-scanner-values'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'

/** The first `endByteOffset` bytes of `filePath`: the stretch of a parent rollout a fork inherits. */
export type CodexInheritedRolloutSegment = { filePath: string; endByteOffset: number }

type HistoryBase = { threadId: string; endOrdinalExclusive: number; endByteOffset?: number }

export type CodexRolloutResolver = (threadId: string, childPath: string) => Promise<string | null>

/** Where a rollout may sit below a Codex home; an archived one keeps no date folders. */
export const CODEX_ROLLOUT_LAYOUT =
  /^(?:sessions\/\d{4}\/\d{2}\/\d{2}|archived_sessions)\/rollout-[^/]+\.jsonl$/

const MAX_FORK_DEPTH = 64
const MAX_SESSION_META_BYTES = 8 * 1024 * 1024

/**
 * The parent history a Codex rollout inherits instead of holding: a forked thread's rollout keeps
 * only its own records, its `session_meta.history_base` naming the parent thread and the point in
 * the parent's rollout the fork was taken at. Answers the segments to read before the rollout
 * itself, oldest first, following forks of forks. Empty for a rollout that holds its whole history.
 * Throws when a named parent cannot be found or does not reach the boundary, since the history
 * would be partial. Only reads; no rollout is changed.
 */
export async function codexInheritedRolloutSegments(
  filePath: string,
  resolveRollout: CodexRolloutResolver = resolveRolloutBesideChild
): Promise<CodexInheritedRolloutSegment[]> {
  const newestFirst: CodexInheritedRolloutSegment[] = []
  const seen = new Set<string>()
  let current = filePath
  for (;;) {
    const base = historyBase(await readFirstLine(current))
    if (!base) {
      return newestFirst.toReversed()
    }
    if (newestFirst.length >= MAX_FORK_DEPTH || seen.has(base.threadId)) {
      throw new Error('This Codex conversation inherits history in a loop or too deeply to read.')
    }
    seen.add(base.threadId)
    const parent = await resolveRollout(base.threadId, current)
    if (!parent) {
      throw new Error('The Codex conversation this one was forked from could not be found.')
    }
    newestFirst.push({ filePath: parent, endByteOffset: await boundaryOffset(parent, base) })
    current = parent
  }
}

/**
 * The rollouts `filePath` inherits from that Codex home `to` lacks and `from` holds, oldest first.
 * Throws when a parent is in neither home, or when `assertSameRollout` rejects the two homes' copies.
 */
export async function codexInheritedRolloutsToMove(
  filePath: string,
  homes: { from: string; to: string },
  lookup: {
    findRollout: (threadId: string, home: string) => Promise<string | null>
    assertSameRollout: (held: string, present: string) => Promise<void>
  }
): Promise<string[]> {
  const missing: string[] = []
  await codexInheritedRolloutSegments(filePath, async (parentId) => {
    const held = await lookup.findRollout(parentId, homes.from)
    const present = await lookup.findRollout(parentId, homes.to)
    if (held && present) {
      await lookup.assertSameRollout(held, present)
    }
    if (held && !present) {
      missing.unshift(held)
    }
    return present ?? held
  })
  return missing
}

/** The folders of a Codex home that may hold a parent rollout, live sessions first. */
export function codexInheritedRolloutDirs(home: string): string[] {
  return [join(home, 'sessions'), join(home, 'archived_sessions')]
}

/** A parent is looked up in the Codex home that holds the child. */
const resolveRolloutBesideChild: CodexRolloutResolver = (threadId, childPath) => {
  const home = codexHomeOf(childPath)
  return resolveSessionFilePath(
    'codex',
    threadId,
    home ? { codexSessionsDirs: codexInheritedRolloutDirs(home) } : {}
  )
}

function codexHomeOf(rolloutPath: string): string | null {
  for (let dir = dirname(rolloutPath); dir !== dirname(dir); dir = dirname(dir)) {
    const name = basename(dir)
    if (name === 'sessions' || name === 'archived_sessions') {
      return dirname(dir)
    }
  }
  return null
}

function historyBase(line: string | null): HistoryBase | null {
  const record = line ? parseJsonObject(line) : null
  if (record?.type !== 'session_meta') {
    return null
  }
  const base = asRecord(asRecord(record.payload)?.history_base)
  if (!base) {
    return null
  }
  // Codex stores a rollout ID here; it differs from the thread ID once the parent was reverted.
  const threadId = base.thread_id
  const endOrdinalExclusive = base.end_ordinal_exclusive
  const endByteOffset = base.end_byte_offset
  if (
    typeof threadId !== 'string' ||
    !threadId.trim() ||
    typeof endOrdinalExclusive !== 'number' ||
    !Number.isSafeInteger(endOrdinalExclusive) ||
    endOrdinalExclusive < 0
  ) {
    throw new Error(
      'This Codex conversation names its inherited history in a form Quirky cannot read.'
    )
  }
  return {
    threadId,
    endOrdinalExclusive,
    ...(typeof endByteOffset === 'number' &&
    Number.isSafeInteger(endByteOffset) &&
    endByteOffset > 0
      ? { endByteOffset }
      : {})
  }
}

/** The byte offset just past the parent's `endOrdinalExclusive`th record. The recorded byte offset
 *  is taken when it ends a record; otherwise records are counted. */
async function boundaryOffset(parentPath: string, base: HistoryBase): Promise<number> {
  if (base.endOrdinalExclusive === 0) {
    return 0
  }
  if (base.endByteOffset !== undefined && (await endsRecordAt(parentPath, base.endByteOffset))) {
    return base.endByteOffset
  }
  let records = 0
  let offset = 0
  for await (const chunk of createReadStream(parentPath)) {
    const bytes: Buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    for (let index = bytes.indexOf(0x0a); index !== -1; index = bytes.indexOf(0x0a, index + 1)) {
      records += 1
      if (records === base.endOrdinalExclusive) {
        return offset + index + 1
      }
    }
    offset += bytes.length
  }
  throw new Error('The Codex conversation this one was forked from is shorter than its fork point.')
}

async function endsRecordAt(filePath: string, offset: number): Promise<boolean> {
  const handle = await open(filePath, 'r')
  try {
    const byte = Buffer.alloc(1)
    const { bytesRead } = await handle.read(byte, 0, 1, offset - 1)
    return bytesRead === 1 && byte[0] === 0x0a
  } finally {
    await handle.close()
  }
}

async function readFirstLine(filePath: string): Promise<string | null> {
  const parts: Buffer[] = []
  let length = 0
  for await (const chunk of createReadStream(filePath, { end: MAX_SESSION_META_BYTES - 1 })) {
    const bytes: Buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    const newline = bytes.indexOf(0x0a)
    if (newline !== -1) {
      parts.push(bytes.subarray(0, newline))
      return Buffer.concat(parts).toString('utf8')
    }
    parts.push(bytes)
    length += bytes.length
  }
  return length > 0 ? Buffer.concat(parts).toString('utf8') : null
}
