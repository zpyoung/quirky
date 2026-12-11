import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES } from '../../shared/remote-runtime-memory-limits'
import type { HandlerContext } from '../dispatch'
import { getPresentStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'

export async function applyFileWriteContent(
  ctx: HandlerContext,
  params: Record<string, unknown>
): Promise<void> {
  const source = getPresentStringFlag(ctx.flags, 'content-file')
  if (source === undefined) {
    return
  }
  if (Object.hasOwn(params, 'content')) {
    throw new RuntimeClientError('invalid_argument', 'Use either --content-file or JSON content.')
  }
  try {
    const file = await open(resolve(ctx.cwd, source), constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const stats = await file.stat()
      if (!stats.isFile() || stats.size > REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES) {
        throw new Error(
          `Expected a regular UTF-8 file of at most ${REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES / 1024} KiB.`
        )
      }
      const bytes = Buffer.alloc(stats.size + 1)
      let size = 0
      while (size < bytes.length) {
        const { bytesRead } = await file.read(bytes, size, bytes.length - size, size)
        if (bytesRead === 0) {
          break
        }
        size += bytesRead
      }
      if (size !== stats.size) {
        throw new Error('The source file changed while it was being read.')
      }
      params.content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, size)
      )
    } finally {
      await file.close()
    }
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Cannot read --content-file: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
