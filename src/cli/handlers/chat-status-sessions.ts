import { RuntimeClientError } from '../runtime/types'
import {
  ChatStatusSnapshotSchema,
  type ChatStatusSession
} from '../../shared/public-rpc/public-methods/chat'
import { publicCallOptions, type ChatClient } from './chat-mutation-envelope'

const STATUS_SNAPSHOT_TIMEOUT_MS = 10_000

/**
 * The sessions in the host's status snapshot; the stream is closed after its first authoritative
 * frame. Naming-only snapshots — the ones carrying `namingActiveSessionIds` — precede the full
 * snapshot and say nothing about which sessions exist, so they are skipped, never read as an
 * empty list. A malformed authoritative snapshot or none within the timeout rejects instead of
 * leaving the stream open.
 */
export async function readStatusSessions(client: ChatClient): Promise<ChatStatusSession[]> {
  const stop = new AbortController()
  const seen: { sessions?: ChatStatusSession[] } = {}
  let fail: (error: RuntimeClientError) => void = () => {}
  const failed = new Promise<never>((_resolve, reject) => {
    fail = (error) => {
      stop.abort()
      reject(error)
    }
  })
  const timer = setTimeout(() => {
    fail(
      new RuntimeClientError('timeout', 'The host did not send a chat status snapshot in time.', {
        reason: 'status_snapshot_timeout',
        next: [{ command: 'quirky status', why: 'check that the Quirky runtime is up' }]
      })
    )
  }, STATUS_SNAPSHOT_TIMEOUT_MS)
  try {
    await Promise.race([
      client.stream(
        'agentSession.subscribeStatus',
        {},
        (frame) => {
          if (seen.sessions !== undefined) {
            return
          }
          const parsed = ChatStatusSnapshotSchema.safeParse(frame)
          if (parsed.success) {
            // Naming metadata precedes the full snapshot; only a snapshot without it is the list.
            if (
              typeof frame === 'object' &&
              frame !== null &&
              'namingActiveSessionIds' in frame &&
              frame.namingActiveSessionIds !== undefined
            ) {
              return
            }
            seen.sessions = parsed.data.sessions
            clearTimeout(timer)
            stop.abort()
            return
          }
          // other frame types are not snapshots and are skipped
          if (isSnapshotFrame(frame)) {
            fail(
              new RuntimeClientError(
                'invalid_runtime_response',
                'The host sent a malformed chat status snapshot.',
                { reason: 'invalid_status_snapshot' }
              )
            )
          }
        },
        { signal: stop.signal, ...publicCallOptions() }
      ),
      failed
    ])
  } finally {
    clearTimeout(timer)
  }
  if (seen.sessions === undefined) {
    throw new RuntimeClientError(
      'unavailable',
      'The host closed the chat status stream before sending a snapshot.',
      {
        reason: 'no_status_snapshot',
        next: [{ command: 'quirky status', why: 'check that the Quirky runtime is up' }]
      }
    )
  }
  return seen.sessions
}

function isSnapshotFrame(frame: unknown): boolean {
  return typeof frame === 'object' && frame !== null && 'type' in frame && frame.type === 'snapshot'
}
