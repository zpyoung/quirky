import { createReadStream, type Stats } from 'node:fs'
import { open, stat, type FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import {
  readSshTranscript,
  statSshTranscript,
  type SshTranscriptHandle
} from './ssh-transcript-fs-access'
import { parseSshTranscriptPath } from './ssh-transcript-path'

const TRANSCRIPT_READ_CHUNK_BYTES = 1024 * 1024

export type TranscriptFileHandle = FileHandle | SshTranscriptHandle
/** The stat fields the transcript readers use; an SSH host answers only these. */
export type TranscriptFileStats = Pick<Stats, 'size' | 'mtimeMs' | 'ctimeMs' | 'dev' | 'ino'>

/** Stat for the transcript readers, which may also name a file on an SSH host. */
export function transcriptFileStat(path: string): Promise<TranscriptFileStats> {
  const ssh = parseSshTranscriptPath(path)
  return ssh ? statSshTranscript(ssh) : stat(path)
}

export function openTranscriptFile(path: string): Promise<TranscriptFileHandle> {
  const ssh = parseSshTranscriptPath(path)
  return ssh ? Promise.resolve({ sshTranscript: ssh }) : open(path, 'r')
}

export function readTranscriptFile(
  handle: TranscriptFileHandle,
  buffer: Buffer,
  offset: number,
  length: number,
  position: number
): Promise<{ bytesRead: number; buffer: Buffer }> {
  return 'sshTranscript' in handle
    ? readSshTranscript(handle)
    : handle.read(buffer, offset, length, position)
}

export function closeTranscriptHandle(handle: TranscriptFileHandle): Promise<void> {
  return 'sshTranscript' in handle ? Promise.resolve() : handle.close()
}

/** Open, read one slice, close: for callers that want bytes at an offset and never touch the handle. */
export async function readTranscriptSlice(
  path: string,
  position: number,
  length: number
): Promise<Buffer> {
  const handle = await openTranscriptFile(path)
  try {
    const buffer = Buffer.allocUnsafe(length)
    const { bytesRead } = await readTranscriptFile(handle, buffer, 0, length, position)
    return buffer.subarray(0, bytesRead)
  } finally {
    await closeTranscriptHandle(handle)
  }
}

export type TranscriptReadStreamOptions = {
  start?: number
  /** Inclusive, matching `createReadStream`. */
  end?: number
  /** Unset yields `Buffer`s the consumer must decode incrementally itself. */
  encoding?: BufferEncoding
}

async function* sshTranscriptChunks(
  path: string,
  options: TranscriptReadStreamOptions
): AsyncGenerator<Buffer | string> {
  const handle = await openTranscriptFile(path)
  // Why: chunk boundaries can split a codepoint, so slices can't be decoded independently.
  const decoder = options.encoding ? new StringDecoder(options.encoding) : null
  try {
    let position = options.start ?? 0
    for (;;) {
      const length =
        options.end === undefined
          ? TRANSCRIPT_READ_CHUNK_BYTES
          : Math.min(TRANSCRIPT_READ_CHUNK_BYTES, options.end - position + 1)
      if (length <= 0) {
        break
      }
      const buffer = Buffer.allocUnsafe(length)
      const { bytesRead } = await readTranscriptFile(handle, buffer, 0, length, position)
      if (bytesRead <= 0) {
        break
      }
      position += bytesRead
      const chunk = buffer.subarray(0, bytesRead)
      if (!decoder) {
        yield chunk
        continue
      }
      const decoded = decoder.write(chunk)
      if (decoded) {
        yield decoded
      }
    }
    const trailing = decoder?.end()
    if (trailing) {
      yield trailing
    }
  } finally {
    await closeTranscriptHandle(handle)
  }
}

/** A read stream over a local transcript, or over one on an SSH host. */
export function openTranscriptReadStream(
  path: string,
  options: TranscriptReadStreamOptions,
  signal?: AbortSignal
): Readable {
  return parseSshTranscriptPath(path)
    ? Readable.from(sshTranscriptChunks(path, options))
    : createReadStream(path, { ...options, signal })
}
