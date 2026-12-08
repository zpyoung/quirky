import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const MAX_LOCKED_TEST_BYTES = 256 * 1024

export class LockedTestTooLargeError extends Error {
  readonly reason = 'test-too-large' as const

  constructor(byteLength: number) {
    super(`Locked test file exceeds ${MAX_LOCKED_TEST_BYTES} bytes (got ${byteLength}).`)
    this.name = 'LockedTestTooLargeError'
  }
}

function assertSafeSegment(value: string, label: string): void {
  if (
    !value ||
    value === '.' ||
    value === '..' ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0')
  ) {
    throw new Error(`Invalid ${label} for locked test path: "${value}".`)
  }
}

export function sha256Hex(utf8: string): string {
  return createHash('sha256').update(utf8, 'utf8').digest('hex')
}

export class PipelineLockedTests {
  constructor(private readonly userDataDir: string) {}

  pathFor(workstreamId: string, pipelineRunId: string, stageId: string): string {
    assertSafeSegment(workstreamId, 'workstreamId')
    assertSafeSegment(pipelineRunId, 'pipelineRunId')
    assertSafeSegment(stageId, 'stageId')
    const baseDir = resolve(this.userDataDir, 'workstream-pipelines')
    const target = resolve(baseDir, workstreamId, pipelineRunId, `${stageId}.locked-test`)
    const rel = relative(baseDir, target)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error('Locked test path escaped base directory.')
    }
    return target
  }

  async save(args: {
    workstreamId: string
    pipelineRunId: string
    stageId: string
    utf8: string
  }): Promise<{ sha256: string }> {
    const byteLength = Buffer.byteLength(args.utf8, 'utf8')
    if (byteLength > MAX_LOCKED_TEST_BYTES) {
      throw new LockedTestTooLargeError(byteLength)
    }

    const target = this.pathFor(args.workstreamId, args.pipelineRunId, args.stageId)
    const dir = dirname(target)
    await mkdir(dir, { recursive: true })
    const tmpPath = join(dir, `.locked-test-${randomUUID()}.tmp`)
    try {
      await writeFile(tmpPath, args.utf8, 'utf8')
      await rename(tmpPath, target)
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined)
      throw error
    }

    return { sha256: sha256Hex(args.utf8) }
  }

  async readVerified(args: {
    workstreamId: string
    pipelineRunId: string
    stageId: string
    expectedSha256: string
  }): Promise<{ ok: true; utf8: string } | { ok: false; reason: 'locked-test-corrupt' }> {
    const target = this.pathFor(args.workstreamId, args.pipelineRunId, args.stageId)
    try {
      const utf8 = await readFile(target, 'utf8')
      if (sha256Hex(utf8) !== args.expectedSha256) {
        return { ok: false, reason: 'locked-test-corrupt' }
      }
      return { ok: true, utf8 }
    } catch {
      return { ok: false, reason: 'locked-test-corrupt' }
    }
  }
}
