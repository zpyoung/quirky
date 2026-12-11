import type { FileHandle } from 'node:fs/promises'
import { constants, createZstdDecompress } from 'node:zlib'
import { asRecord, parseJsonObject } from '../ai-vault/session-scanner-values'

const MAX_HEADER_BYTES = 8 * 1024 * 1024
const UUID_PATTERN = '[\\da-f]{8}-(?:[\\da-f]{4}-){3}[\\da-f]{12}'
const UUID = new RegExp(`^${UUID_PATTERN}$`, 'i')
const ROLLOUT = new RegExp(
  `^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-(${UUID_PATTERN})(?:_(${UUID_PATTERN}))?\\.jsonl(?:\\.zst)?$`,
  'i'
)

type RolloutReferenceMetadata = {
  threadId: string
  historyBaseId: string | null
  parents: ReadonlySet<string>
}

export function isCodexHistoryId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

export function codexHistoryThreadId(id: string): string {
  return UUID.test(id) ? id.toLowerCase() : id
}

export function codexPhysicalRolloutId(fileName: string): string | undefined {
  const ids = ROLLOUT.exec(fileName)
  return (ids?.[2] ?? ids?.[1])?.toLowerCase()
}

export async function readCodexRolloutReferenceMetadata(
  file: FileHandle,
  compressed: boolean,
  signal?: AbortSignal
): Promise<RolloutReferenceMetadata | null> {
  const source = file.createReadStream({ start: 0, autoClose: false, signal })
  const input = compressed
    ? source.compose(createZstdDecompress({ params: { [constants.ZSTD_d_windowLogMax]: 24 } }))
    : source
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of input) {
    if (!Buffer.isBuffer(chunk)) {
      return null
    }
    const newline = chunk.indexOf(0x0a)
    const length = newline === -1 ? chunk.length : newline
    size += length
    if (size >= MAX_HEADER_BYTES) {
      return null
    }
    if (newline !== -1) {
      const tail = chunk.subarray(0, length)
      if (chunks.length > 0) {
        chunks.push(tail)
      }
      const bytes = chunks.length > 0 ? Buffer.concat(chunks, size) : tail
      return parseMetadata(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    }
    chunks.push(chunk)
  }
  return null
}

function parseMetadata(line: string): RolloutReferenceMetadata | null {
  const record = parseJsonObject(line)
  if (record?.type !== 'session_meta') {
    return null
  }
  const meta = record.payload === undefined ? record : asRecord(record.payload)
  if (!meta) {
    return null
  }
  const ids = [
    meta.id,
    meta.session_id,
    meta.thread_id,
    record.id,
    record.session_id,
    record.thread_id
  ]
  const id = ids.find(isCodexHistoryId)
  if (!id) {
    return null
  }
  const threadId = codexHistoryThreadId(id)
  if (
    ids.some(
      (candidate) =>
        candidate != null &&
        (!isCodexHistoryId(candidate) || codexHistoryThreadId(candidate) !== threadId)
    )
  ) {
    return null
  }
  const mode = meta.history_mode
  const historyBase = asRecord(meta.history_base)
  const baseId = historyBase?.thread_id
  const fork = meta.forked_from_id
  const subagent = asRecord(meta.source)?.subagent
  const spawnSource = asRecord(subagent)
  const spawn = spawnSource?.thread_spawn
  const spawnParent = asRecord(spawn)?.parent_thread_id ?? meta.parent_thread_id
  const ordinal = historyBase?.end_ordinal_exclusive
  if (
    (mode != null && mode !== 'legacy' && mode !== 'paginated') ||
    (meta.history_base != null &&
      (!isCodexHistoryId(baseId) ||
        typeof ordinal !== 'number' ||
        !Number.isSafeInteger(ordinal) ||
        ordinal < 0)) ||
    (meta.attached_thread != null && typeof meta.attached_thread !== 'boolean') ||
    (meta.attached_thread === true && !isCodexHistoryId(fork)) ||
    ((subagent === 'thread_spawn' || (spawnSource && Object.hasOwn(spawnSource, 'thread_spawn'))) &&
      !isCodexHistoryId(spawnParent))
  ) {
    return null
  }

  const parents = new Set<string>()
  for (const parent of [fork, meta.parent_thread_id, spawnParent]) {
    if (parent == null) {
      continue
    }
    if (!isCodexHistoryId(parent)) {
      return null
    }
    const parentId = codexHistoryThreadId(parent)
    if (parentId === threadId) {
      return null
    }
    parents.add(parentId)
  }
  return mode === 'paginated' && fork != null && !historyBase && meta.attached_thread !== true
    ? null
    : {
        threadId,
        historyBaseId: isCodexHistoryId(baseId) ? codexHistoryThreadId(baseId) : null,
        parents
      }
}
