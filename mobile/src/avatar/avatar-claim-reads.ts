import { z } from 'zod'
import { avatarCheckSchema, avatarLogEntrySchema } from '../../../src/shared/avatar/avatar-schema'
import {
  AVATAR_LOG_READ_LIMIT_MAX,
  type AvatarCheck,
  type AvatarLogEntry
} from '../../../src/shared/avatar/avatar-types'
import { readHostMethodReply } from '../host-screen/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { AVATAR_REFRESH_MS } from './use-avatar'

const avatarCheckRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.checkGet-or-skip',
    method: 'avatar.checkGet',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-check', z.looseObject({ check: avatarCheckSchema.nullable() }))
  })
)

const avatarLogRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.log-or-skip',
    method: 'avatar.log',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-log', z.looseObject({ entries: z.array(avatarLogEntrySchema) }))
  })
)

// a check never changes once written, so one read per id serves every chip that cites it
const checkReads = new WeakMap<RpcClient, Map<string, Promise<AvatarCheck | null>>>()
const logReads = new WeakMap<
  RpcClient,
  { at: number; entries: Promise<readonly AvatarLogEntry[] | null> }
>()

/** The check Quirky recorded under `checkId`, or null when the host has none or can't say. */
export function readAvatarCheck(client: RpcClient, checkId: string): Promise<AvatarCheck | null> {
  let reads = checkReads.get(client)
  if (reads === undefined) {
    reads = new Map()
    checkReads.set(client, reads)
  }
  const cached = reads.get(checkId)
  if (cached !== undefined) {
    return cached
  }
  const forget = (): null => {
    reads.delete(checkId)
    return null
  }
  const read = avatarCheckRead.request(client, { checkId }).then((reply) => {
    const result = readHostMethodReply(reply, avatarCheckRead.interpret)
    return result.kind === 'answered' ? result.value.check : forget()
  }, forget)
  reads.set(checkId, read)
  return read
}

/** The newest log entries, shared by timeline rows and the claim chips that cite them. */
export function readAvatarLog(client: RpcClient): Promise<readonly AvatarLogEntry[] | null> {
  const now = Date.now()
  let cached = logReads.get(client)
  if (cached === undefined || now - cached.at >= AVATAR_REFRESH_MS) {
    const entries = avatarLogRead
      .request(client, { limit: AVATAR_LOG_READ_LIMIT_MAX })
      .then((reply) => {
        const result = readHostMethodReply(reply, avatarLogRead.interpret)
        return result.kind === 'answered' ? result.value.entries : null
      })
      .catch(() => null)
    cached = { at: now, entries }
    logReads.set(client, cached)
  }
  return cached.entries
}

export async function readAvatarLogEntry(
  client: RpcClient,
  id: string
): Promise<AvatarLogEntry | null> {
  return (await readAvatarLog(client))?.find((entry) => entry.id === id) ?? null
}

/** Drops cached reads; for tests. */
export function resetAvatarClaimReads(client: RpcClient): void {
  checkReads.delete(client)
  logReads.delete(client)
}
