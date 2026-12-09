import { randomUUID } from 'node:crypto'
import {
  RUNTIME_RPC_MAX_STAGED_REPLY_BYTES,
  RUNTIME_RPC_STAGED_REPLY_PART_CHARS,
  type RuntimeRpcReadStagedReplyParams,
  type RuntimeRpcStagedReplyHandle
} from '../../../shared/runtime-rpc-staged-reply'
import type { DevicePrincipal } from '../device-principal'

const MAX_STAGED_BYTES = 2 * RUNTIME_RPC_MAX_STAGED_REPLY_BYTES
const STAGED_REPLY_IDLE_MS = 60_000

type StagedReply = {
  owner: Pick<DevicePrincipal, 'deviceId' | 'callerFingerprint' | 'credentialRevision'>
  text: string
  bytes: number
  nextOffset: number
  timer: NodeJS.Timeout
}

export class RuntimeRpcStagedReplies {
  private readonly replies = new Map<string, StagedReply>()
  private stagedBytes = 0

  stage(owner: DevicePrincipal, text: string, bytes: number): RuntimeRpcStagedReplyHandle | null {
    if (bytes > RUNTIME_RPC_MAX_STAGED_REPLY_BYTES || this.stagedBytes + bytes > MAX_STAGED_BYTES) {
      return null
    }
    const replyId = randomUUID()
    const timer = setTimeout(() => this.drop(replyId), STAGED_REPLY_IDLE_MS)
    timer.unref()
    const { deviceId, callerFingerprint, credentialRevision } = owner
    this.replies.set(replyId, {
      owner: { deviceId, callerFingerprint, credentialRevision },
      text,
      bytes,
      nextOffset: 0,
      timer
    })
    this.stagedBytes += bytes
    return { replyId, length: text.length }
  }

  read(
    owner: DevicePrincipal,
    { replyId, offset }: RuntimeRpcReadStagedReplyParams
  ): string | null {
    const reply = this.replies.get(replyId)
    if (
      !reply ||
      reply.owner.deviceId !== owner.deviceId ||
      reply.owner.callerFingerprint !== owner.callerFingerprint ||
      reply.owner.credentialRevision !== owner.credentialRevision ||
      reply.nextOffset !== offset
    ) {
      return null
    }
    let end = Math.min(offset + RUNTIME_RPC_STAGED_REPLY_PART_CHARS, reply.text.length)
    const tail = reply.text.charCodeAt(end - 1)
    if (end < reply.text.length && tail >= 0xd800 && tail <= 0xdbff) {
      end -= 1
    }
    const part = reply.text.slice(offset, end)
    if (end === reply.text.length) {
      this.drop(replyId)
    } else {
      reply.nextOffset = end
      reply.timer.refresh()
    }
    return part
  }

  clear(): void {
    for (const { timer } of this.replies.values()) {
      clearTimeout(timer)
    }
    this.replies.clear()
    this.stagedBytes = 0
  }

  private drop(replyId: string): void {
    const reply = this.replies.get(replyId)
    if (reply) {
      clearTimeout(reply.timer)
      this.replies.delete(replyId)
      this.stagedBytes -= reply.bytes
    }
  }
}
