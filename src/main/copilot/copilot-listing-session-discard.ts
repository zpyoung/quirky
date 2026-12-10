import { lstat, open, realpath, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import type { AcpListingSession } from '../acp/acp-launch-specs'

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Real Copilot workspace.yaml metadata is ~300 bytes; refuse oversized files before buffering/parsing.
const MAX_WORKSPACE_YAML_BYTES = 16 * 1024

const workspaceYamlSchema =
  z.looseObject({
    id: z.string().optional(),
    cwd: z.string().min(1)
  })

async function readBoundedRegularFile(filePath: string, maxBytes: number): Promise<string | null> {
  // Check lstat before open so FIFOs or symlinks cannot block a libuv threadpool worker.
  const preInfo = await lstat(filePath).catch(() => null)
  if (!preInfo || !preInfo.isFile() || preInfo.size > maxBytes) {
    return null
  }
  let handle
  try {
    handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) {
      return null
    }
    const buffer = Buffer.alloc(maxBytes + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (bytesRead === 0) {
        break
      }
      offset += bytesRead
      if (offset > maxBytes) {
        return null
      }
    }
    return buffer.subarray(0, offset).toString('utf8')
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Copilot cannot delete sessions over ACP, so a listing session is removed from disk after exit
 *  only when its `workspace.yaml` proves it belongs to the listing's private folder. */
export async function discardCopilotListingSession({
  sessionId,
  cwd,
  accountHomePath
}: AcpListingSession): Promise<void> {
  if (!SESSION_ID.test(sessionId) || !cwd || !accountHomePath) {
    return
  }
  const sessionStateDir = join(accountHomePath, 'session-state')
  const sessionDir = join(sessionStateDir, sessionId)
  if (!(await lstat(sessionStateDir).catch(() => null))?.isDirectory() ||
      !(await lstat(sessionDir).catch(() => null))?.isDirectory()) {
    return
  }
  const raw = await readBoundedRegularFile(
    join(sessionDir, 'workspace.yaml'),
    MAX_WORKSPACE_YAML_BYTES
  )
  if (raw === null) {
    return
  }
  let parsed: unknown
  try {
    parsed = parseYaml(raw, { maxAliasCount: 0 })
  } catch {
    return
  }
  const workspace = workspaceYamlSchema.safeParse(parsed)
  if (!workspace.success || !isAbsolute(workspace.data.cwd)) {
    return
  }
  if (
    workspace.data.id !== undefined &&
    workspace.data.id.toLowerCase() !== sessionId.toLowerCase()
  ) {
    return
  }
  const [recordedCwd, listingCwd] = await Promise.all([
    realpath(workspace.data.cwd).catch(() => null),
    realpath(cwd).catch(() => null)
  ])
  if (!listingCwd || recordedCwd !== listingCwd) {
    return
  }
  await rm(sessionDir, { recursive: true, force: true })
  const locks = join(sessionStateDir, '.session-operation-locks')
  if ((await lstat(locks).catch(() => null))?.isDirectory()) {
    await rm(join(locks, `${sessionId}.lock`), { force: true })
  }
}
