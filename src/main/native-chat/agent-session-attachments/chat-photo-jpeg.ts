import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { CHAT_MARKED_IMAGE_MAX_BYTES } from '../../../shared/native-chat-file-attachments'
import { readNodeFileWithinLimit } from '../../../shared/node-bounded-file-reader'

export const CHAT_PHOTO_CONVERSION_SOURCE_LIMIT = 18 * 1024 * 1024

/** Work on an owned snapshot, not a path the source can retarget during conversion. */
export async function convertChatPhotoToJpeg(
  bytes: Buffer,
  originalName: string
): Promise<{ name: string; bytes: Buffer } | null> {
  if (bytes.byteLength > CHAT_PHOTO_CONVERSION_SOURCE_LIMIT) {
    return null
  }
  const directory = await mkdtemp(join(tmpdir(), 'quirky-chat-photo-'))
  try {
    const input = join(directory, `source${originalName.match(/\.[^.]+$/)?.[0] ?? ''}`)
    const output = join(directory, 'converted.jpg')
    await writeFile(input, bytes, { mode: 0o600, flag: 'wx' })
    const probe = await runProcess({
      program: '/usr/bin/sips',
      args: ['-g', 'pixelWidth', '-g', 'pixelHeight', input],
      timeoutMs: 5_000,
      maxOutputBytes: 4096,
      killOnOutputLimit: true
    })
    const width = Number(/pixelWidth:\s*(\d+)/.exec(probe.stdout)?.[1])
    const height = Number(/pixelHeight:\s*(\d+)/.exec(probe.stdout)?.[1])
    if (probe.code !== 0 || !(width > 0 && height > 0 && width * height <= 33_000_000)) {
      return null
    }
    const converted = await runProcess({
      program: '/usr/bin/sips',
      args: [
        '-s',
        'format',
        'jpeg',
        '-s',
        'formatOptions',
        '85',
        '-Z',
        '2000',
        input,
        '--out',
        output
      ],
      timeoutMs: 10_000,
      maxOutputBytes: 4096,
      killOnOutputLimit: true
    })
    if (converted.code !== 0) {
      return null
    }
    const result = await readNodeFileWithinLimit(output, CHAT_MARKED_IMAGE_MAX_BYTES, {
      regularFileOnly: true
    })
    if (result.buffer[0] !== 0xff || result.buffer[1] !== 0xd8) {
      return null
    }
    return { name: `${originalName.replace(/\.[^.]+$/, '')}.jpg`, bytes: result.buffer }
  } catch {
    return null
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}
