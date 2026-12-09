import { addAbortSignal, Readable } from 'node:stream'
import { crc32, createInflateRaw } from 'node:zlib'

const MAX_PATHS = 20_000
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024
const MAX_PATH_BYTES = 1024
const MAX_PATH_DEPTH = 64
const CHUNK_BYTES = 64 * 1024
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const LOCAL_HEADER = 0x04034b50
const CENTRAL_HEADER = 0x02014b50
const CENTRAL_END = 0x06054b50
const DATA_DESCRIPTOR = 0x08074b50
const HAS_DESCRIPTOR = 0x0008
const UTF8_NAME = 0x0800

type ZipMember = { path: string; size: number; crc: number; method: number; compressed: Buffer }
type CentralEntry = Omit<ZipMember, 'compressed'> & {
  directory: boolean
  name: Buffer
  offset: number
  packedSize: number
  flags: number
}
type ZipIndex = {
  directories: string[]
  files: Map<string, ZipMember>
  directoryEntries: ZipMember[]
}

function invalidZip(): never {
  throw new Error('Extension package has a malformed or unsupported ZIP archive')
}

function centralDirectory(archive: Buffer): { start: number; end: number; count: number } {
  for (let end = archive.length - 22; end >= Math.max(0, archive.length - 22 - 0xffff); end--) {
    if (
      archive.readUInt32LE(end) !== CENTRAL_END ||
      end + 22 + archive.readUInt16LE(end + 20) !== archive.length
    ) {
      continue
    }
    const count = archive.readUInt16LE(end + 10)
    const size = archive.readUInt32LE(end + 12)
    const start = archive.readUInt32LE(end + 16)
    if (
      archive.readUInt32LE(end + 4) !== 0 ||
      archive.readUInt16LE(end + 8) !== count ||
      start + size !== end
    ) {
      invalidZip()
    }
    if (count > MAX_PATHS) {
      throw new Error('Extension package has too many files')
    }
    return { start, end, count }
  }
  return invalidZip()
}

function readCentralEntry(
  archive: Buffer,
  offset: number,
  end: number
): { entry: CentralEntry; next: number } {
  if (offset + 46 > end || archive.readUInt32LE(offset) !== CENTRAL_HEADER) {
    invalidZip()
  }
  const flags = archive.readUInt16LE(offset + 8)
  const method = archive.readUInt16LE(offset + 10)
  const crc = archive.readUInt32LE(offset + 16)
  const packedSize = archive.readUInt32LE(offset + 20)
  const size = archive.readUInt32LE(offset + 24)
  const nameLength = archive.readUInt16LE(offset + 28)
  const next =
    offset + 46 + nameLength + archive.readUInt16LE(offset + 30) + archive.readUInt16LE(offset + 32)
  if (
    next > end ||
    (method !== 0 && method !== 8) ||
    (flags & ~(UTF8_NAME | HAS_DESCRIPTOR | (method === 8 ? 6 : 0))) !== 0 ||
    archive.readUInt16LE(offset + 34) !== 0 ||
    (method === 0 && size !== packedSize)
  ) {
    invalidZip()
  }
  if (nameLength === 0 || nameLength > MAX_PATH_BYTES) {
    throw new Error('Extension package has an unsafe ZIP path')
  }
  const name = archive.subarray(offset + 46, offset + 46 + nameLength)
  const fullPath = UTF8.decode(name)
  const directory = fullPath.endsWith('/')
  const path = directory ? fullPath.slice(0, -1) : fullPath
  const attrs = archive.readUInt32LE(offset + 38)
  const mode = (attrs >>> 16) & 0xf000
  if (mode !== 0 && mode !== (directory ? 0x4000 : 0x8000)) {
    throw new Error('Extension package contains a link or non-regular ZIP entry')
  }
  if ((directory && size !== 0) || ((attrs & 0x10) !== 0 && !directory)) {
    invalidZip()
  }
  return {
    entry: {
      path,
      directory,
      name,
      size,
      crc,
      method,
      packedSize,
      flags,
      offset: archive.readUInt32LE(offset + 42)
    },
    next
  }
}

function readLocalData(archive: Buffer, entry: CentralEntry, next: number): Buffer {
  const { offset, flags, method, crc, packedSize, size, name } = entry
  if (
    offset + 30 > next ||
    archive.readUInt32LE(offset) !== LOCAL_HEADER ||
    archive.readUInt16LE(offset + 6) !== flags ||
    archive.readUInt16LE(offset + 8) !== method ||
    archive.readUInt16LE(offset + 26) !== name.length
  ) {
    invalidZip()
  }
  const start = offset + 30 + name.length + archive.readUInt16LE(offset + 28)
  const end = start + packedSize
  if (end > next || !name.equals(archive.subarray(offset + 30, offset + 30 + name.length))) {
    invalidZip()
  }
  const hasDescriptor = (flags & HAS_DESCRIPTOR) !== 0
  const localCrc = archive.readUInt32LE(offset + 14)
  const localPacked = archive.readUInt32LE(offset + 18)
  const localSize = archive.readUInt32LE(offset + 22)
  if (
    (localCrc !== crc && !(hasDescriptor && localCrc === 0)) ||
    (localPacked !== packedSize && !(hasDescriptor && localPacked === 0)) ||
    (localSize !== size && !(hasDescriptor && localSize === 0))
  ) {
    invalidZip()
  }
  if (hasDescriptor) {
    const descriptor =
      next - end === 16 && archive.readUInt32LE(end) === DATA_DESCRIPTOR ? end + 4 : end
    if (
      descriptor + 12 !== next ||
      archive.readUInt32LE(descriptor) !== crc ||
      archive.readUInt32LE(descriptor + 4) !== packedSize ||
      archive.readUInt32LE(descriptor + 8) !== size
    ) {
      invalidZip()
    }
  } else if (end !== next) {
    invalidZip()
  }
  return archive.subarray(start, end)
}

type PlannedPath = { path: string; directory: boolean; explicit: boolean }

function planPath(
  entry: CentralEntry,
  planned: Map<string, PlannedPath>,
  directories: string[]
): void {
  const segments = entry.path.split('/')
  if (
    segments.length > MAX_PATH_DEPTH ||
    entry.path.includes('\\') ||
    entry.path.includes('\0') ||
    /^[a-z]:/i.test(entry.path) ||
    segments.some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`Extension package has an unsafe ZIP path: ${JSON.stringify(entry.path)}`)
  }
  let path = ''
  let folded = ''
  for (const [index, segment] of segments.entries()) {
    const explicit = index === segments.length - 1
    const directory = !explicit || entry.directory
    path += index === 0 ? segment : `/${segment}`
    // Reject common macOS aliases before writing; exclusive filesystem operations catch any others.
    const normalized = segment.normalize('NFD').toLowerCase().normalize('NFD')
    folded += index === 0 ? normalized : `/${normalized}`
    const existing = planned.get(folded)
    if (existing) {
      if (
        existing.path !== path ||
        !existing.directory ||
        !directory ||
        (existing.explicit && explicit)
      ) {
        throw new Error(`Extension package has colliding ZIP paths: ${JSON.stringify(entry.path)}`)
      }
      existing.explicit ||= explicit
    } else {
      planned.set(folded, { path, directory, explicit })
      if (planned.size > MAX_PATHS) {
        throw new Error('Extension package has too many files')
      }
      if (directory) {
        directories.push(path)
      }
    }
  }
}

export function indexExtensionZip(archive: Buffer): ZipIndex {
  const { start, end, count } = centralDirectory(archive)
  const planned = new Map<string, PlannedPath>()
  const directories: string[] = []
  const entries: CentralEntry[] = []
  let offset = start
  let unpackedBytes = 0
  for (let index = 0; index < count; index++) {
    const { entry, next } = readCentralEntry(archive, offset, end)
    unpackedBytes += entry.size
    if (unpackedBytes > MAX_UNPACKED_BYTES) {
      throw new Error('Extension package expands beyond its size limit')
    }
    planPath(entry, planned, directories)
    entries.push(entry)
    offset = next
  }
  if (offset !== end) {
    invalidZip()
  }

  entries.sort((a, b) => a.offset - b.offset)
  if ((entries[0]?.offset ?? 0) !== 0 || (entries.at(-1)?.offset ?? -1) >= start) {
    invalidZip()
  }
  const files = new Map<string, ZipMember>()
  const directoryEntries: ZipMember[] = []
  for (const [index, { path, size, method, crc, directory }] of entries.entries()) {
    const compressed = readLocalData(archive, entries[index], entries[index + 1]?.offset ?? start)
    const member = { path, size, method, crc, compressed }
    if (directory) {
      directoryEntries.push(member)
    } else {
      files.set(path, member)
    }
  }
  return { directories, files, directoryEntries }
}

function* splitChunks(bytes: Buffer): Generator<Buffer> {
  for (let start = 0; start < bytes.length; start += CHUNK_BYTES) {
    yield bytes.subarray(start, start + CHUNK_BYTES)
  }
}

export async function* readZipMember(
  member: ZipMember,
  signal?: AbortSignal
): AsyncGenerator<Buffer> {
  signal?.throwIfAborted()
  const inflater = member.method === 8 ? createInflateRaw() : null
  const compressed = splitChunks(member.compressed)
  const source = inflater ? Readable.from(compressed, { objectMode: false }) : null
  if (inflater && signal) {
    addAbortSignal(signal, inflater)
  }
  let bytes = 0
  let crc = 0
  try {
    const chunks: AsyncIterable<Buffer> | Iterable<Buffer> =
      inflater && source ? source.pipe(inflater) : compressed
    for await (const chunk of chunks) {
      signal?.throwIfAborted()
      bytes += chunk.length
      if (bytes > member.size) {
        throw new Error('Extension ZIP entry expands beyond its declared size')
      }
      crc = crc32(chunk, crc)
      yield chunk
    }
    if (
      bytes !== member.size ||
      crc !== member.crc ||
      (inflater && inflater.bytesWritten !== member.compressed.length)
    ) {
      throw new Error('Extension ZIP entry does not match its declared size or checksum')
    }
  } finally {
    source?.destroy()
    inflater?.destroy()
  }
}

export async function readSmallZipMember(
  member: ZipMember,
  limit: number,
  signal?: AbortSignal
): Promise<Buffer> {
  if (member.size > limit) {
    throw new Error('Extension ZIP metadata file is too large')
  }
  const bytes = Buffer.alloc(member.size)
  let offset = 0
  for await (const chunk of readZipMember(member, signal)) {
    offset += chunk.copy(bytes, offset)
  }
  return bytes
}
