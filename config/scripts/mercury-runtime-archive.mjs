/**
 * Strict tar.gz reading and deterministic writing for Mercury runtime bundles.
 *
 * The reader never touches the filesystem: it returns regular-file entries in memory and throws a
 * coded error for anything an extractor could be tricked by (links, devices, traversal, duplicates,
 * oversize members). The writer produces byte-identical archives for identical inputs.
 */
import { gunzipSync, gzipSync } from 'node:zlib'

export class ArchiveError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const BLOCK = 512
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/
const MAX_DEPTH = 4
const IGNORED_PAX_KEYS =
  /^(?:mtime|atime|ctime|uid|gid|uname|gname|LIBARCHIVE\.[\w.]+|SCHILY\.[\w.]+)$/

export const ARCHIVE_LIMITS = Object.freeze({
  compressedBytes: 512 * 1024 * 1024,
  expandedBytes: 1024 * 1024 * 1024,
  entries: 4096
})

function fail(code, message) {
  throw new ArchiveError(code, message)
}

/** Returns the normalized relative path, or throws when the member name could escape the root. */
export function normalizeMemberPath(raw) {
  const name = raw.startsWith('./') ? raw.slice(2) : raw
  const trimmed = name.endsWith('/') ? name.slice(0, -1) : name
  if (trimmed === '' || trimmed === '.') {
    return ''
  }
  const segments = trimmed.split('/')
  if (segments.length > MAX_DEPTH || segments.some((segment) => !SEGMENT.test(segment))) {
    fail('archive-unsafe-path', `archive member has an unsafe path: ${JSON.stringify(raw)}`)
  }
  return segments.join('/')
}

function field(header, offset, length) {
  const bytes = header.subarray(offset, offset + length)
  const end = bytes.indexOf(0)
  return bytes.subarray(0, end === -1 ? length : end).toString('utf8')
}

function octal(header, offset, length, what) {
  const text = field(header, offset, length).trim()
  if (!/^[0-7]+$/.test(text)) {
    fail('archive-malformed', `archive header has a non-octal ${what}`)
  }
  return Number.parseInt(text, 8)
}

function verifyChecksum(header) {
  const expected = octal(header, 148, 8, 'checksum')
  let sum = 0
  for (let index = 0; index < BLOCK; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : header[index]
  }
  if (sum !== expected) {
    fail('archive-malformed', 'archive header checksum does not match')
  }
}

function parsePax(data) {
  const records = new Map()
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    const length = Number.parseInt(data.subarray(offset, space).toString('utf8'), 10)
    if (
      space === -1 ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      offset + length > data.length
    ) {
      fail('archive-malformed', 'archive has a malformed pax record')
    }
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals <= 0) {
      fail('archive-malformed', 'archive has a malformed pax record')
    }
    records.set(record.slice(0, equals), record.slice(equals + 1))
    offset += length
  }
  for (const key of records.keys()) {
    if (key !== 'path' && key !== 'size' && !IGNORED_PAX_KEYS.test(key)) {
      fail('archive-unsupported-entry', `archive uses an unsupported pax key: ${key}`)
    }
  }
  return records
}

/**
 * Reads a gzip-compressed ustar/pax archive. Returns a Map of normalized path to
 * `{ data: Buffer, executable: boolean }` holding regular files only.
 */
export function readArchive(compressed, limits = ARCHIVE_LIMITS) {
  if (compressed.length > limits.compressedBytes) {
    fail('archive-too-large', 'compressed archive exceeds the size limit')
  }
  let tar
  try {
    tar = gunzipSync(compressed, { maxOutputLength: limits.expandedBytes })
  } catch {
    fail('archive-malformed', 'archive is not valid gzip or expands past the size limit')
  }
  const files = new Map()
  const directories = new Set()
  let pax = null
  let offset = 0
  let entries = 0
  while (true) {
    if (offset + BLOCK > tar.length) {
      fail('archive-malformed', 'archive ends without an end-of-archive marker')
    }
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every((byte) => byte === 0)) {
      if (tar.subarray(offset).some((byte) => byte !== 0)) {
        fail('archive-malformed', 'archive has data after its end-of-archive marker')
      }
      break
    }
    verifyChecksum(header)
    const magic = header.subarray(257, 263).toString('latin1')
    if (magic !== 'ustar\0' && magic !== 'ustar ') {
      fail('archive-malformed', 'archive member is not ustar')
    }
    entries += 1
    if (entries > limits.entries) {
      fail('archive-too-large', 'archive has too many members')
    }
    const type = String.fromCharCode(header[156] || 0x30)
    const prefix = magic === 'ustar\0' ? field(header, 345, 155) : ''
    const headerName = prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100)
    const size = pax?.has('size') ? Number(pax.get('size')) : octal(header, 124, 12, 'size')
    if (!Number.isSafeInteger(size) || size < 0) {
      fail('archive-malformed', 'archive member has an invalid size')
    }
    const dataStart = offset + BLOCK
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) {
      fail('archive-malformed', 'archive member is truncated')
    }
    const data = tar.subarray(dataStart, dataEnd)
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK

    if (type === 'x') {
      if (pax) {
        fail('archive-malformed', 'archive has consecutive pax headers')
      }
      pax = parsePax(data)
      continue
    }
    const rawName = pax?.get('path') ?? headerName
    pax = null
    const path = normalizeMemberPath(rawName)
    if (type === '5') {
      if (size !== 0) {
        fail('archive-malformed', 'archive directory has content')
      }
      if (path !== '') {
        directories.add(path)
      }
      continue
    }
    if (type !== '0') {
      fail(
        'archive-unsupported-entry',
        `archive member ${JSON.stringify(rawName)} is not a regular file`
      )
    }
    if (path === '' || files.has(path) || directories.has(path)) {
      fail('archive-duplicate-entry', `archive member ${JSON.stringify(rawName)} is duplicated`)
    }
    const mode = octal(header, 100, 8, 'mode')
    files.set(path, { data: Buffer.from(data), executable: (mode & 0o111) !== 0 })
  }
  if (pax) {
    fail('archive-malformed', 'archive ends with a dangling pax header')
  }
  for (const path of files.keys()) {
    if (directories.has(path)) {
      fail('archive-duplicate-entry', `archive path ${path} is both a file and a directory`)
    }
  }
  return files
}

function writeOctal(header, offset, length, value) {
  header.write(value.toString(8).padStart(length - 1, '0'), offset, length - 1, 'latin1')
}

function splitName(path) {
  if (Buffer.byteLength(path) <= 100) {
    return { name: path, prefix: '' }
  }
  const cut = path.lastIndexOf('/', 155)
  if (cut <= 0 || Buffer.byteLength(path.slice(cut + 1)) > 100) {
    fail('archive-unsafe-path', `archive path is too long for ustar: ${path}`)
  }
  return { name: path.slice(cut + 1), prefix: path.slice(0, cut) }
}

/**
 * Writes regular files as a deterministic gzip ustar archive: sorted paths, zero timestamps and
 * owners, mode 0755 for executables and 0644 otherwise.
 */
export function writeArchive(files) {
  const blocks = []
  for (const path of [...files.keys()].sort()) {
    const normalized = normalizeMemberPath(path)
    if (normalized !== path) {
      fail('archive-unsafe-path', `archive path is not normalized: ${path}`)
    }
    const { data, executable } = files.get(path)
    const header = Buffer.alloc(BLOCK)
    const { name, prefix } = splitName(path)
    header.write(name, 0, 100, 'utf8')
    writeOctal(header, 100, 8, executable ? 0o755 : 0o644)
    writeOctal(header, 108, 8, 0)
    writeOctal(header, 116, 8, 0)
    writeOctal(header, 124, 12, data.length)
    writeOctal(header, 136, 12, 0)
    header.fill(0x20, 148, 156)
    header[156] = 0x30
    header.write('ustar\0', 257, 6, 'latin1')
    header.write('00', 263, 2, 'latin1')
    header.write(prefix, 345, 155, 'utf8')
    let sum = 0
    for (const byte of header) {
      sum += byte
    }
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1')
    blocks.push(header, data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK))
  }
  blocks.push(Buffer.alloc(BLOCK * 2))
  return gzipSync(Buffer.concat(blocks), { level: 9 })
}
