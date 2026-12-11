import { setTimeout as delay } from 'node:timers/promises'
import { SlackApiError, slackChannelId, slackRecord, slackUserId } from './slack-api'

const DISCOVERY_SECONDS = 24 * 60 * 60
export const SLACK_SETTLE_MS = 5_000
const MICROS_PER_SECOND = 1_000_000n
const OLDER_ROWS_PER_PASS = 15
const OLDER_THREADS_PER_PASS = 2
const MAX_READ_BACKOFF_MS = 120_000

export type SlackIdentity = {
  workspaceId: string
  ownerUserId: string
  botUserId: string
  enterpriseId?: string
}

export type SlackReplyTarget = {
  workspaceId: string
  channelId: string
  threadTs: string
}

export type SlackMessage = {
  eventId: string
  threadId: string
  messageTs: string
  senderUserId: string
  isOwner: boolean
  text: string
  replyTo: SlackReplyTarget
}

export type SlackPollInput = {
  channelId: string
  afterTs: string
  /** Roots of known conversation threads in this channel, including ones older than discovery. */
  threadRoots?: readonly string[]
  throughTs?: string
  signal?: AbortSignal
  /** Persist checkpointTs only after durably accepting or ignoring this message. */
  onMessage: (message: SlackMessage, checkpointTs: string) => Promise<void>
}

export type SlackOlderThreadScan = {
  channelId: string
  afterTs: string
  throughTs: string
  beforeRootTs?: string
  signal?: AbortSignal
  onMessage: (message: SlackMessage) => Promise<void>
}

export function slackTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{6}$/.test(value)
}

export function slackTimestampFromMs(ms: number): string {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 1e15) {
    throw new Error('Invalid Slack timestamp')
  }
  return `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, '0')}000`
}

function compareTs(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)
}

function discoveryCutoff(ts: string): string {
  return `${Math.max(0, Number(ts.split('.')[0]) - DISCOVERY_SECONDS)}.000000`
}

function nextTs(ts: string): string {
  const micros = BigInt(ts.replace('.', '')) + 1n
  return `${micros / MICROS_PER_SECOND}.${String(micros % MICROS_PER_SECOND).padStart(6, '0')}`
}

type ReadMethod = 'conversations.history' | 'conversations.replies'
export type SlackHistoryReader = (
  method: ReadMethod,
  query: Record<string, string>
) => Promise<Record<string, unknown>>

async function readPage(
  read: SlackHistoryReader,
  method: ReadMethod,
  query: Record<string, string>,
  signal?: AbortSignal
) {
  try {
    return await read(method, query)
  } catch (error) {
    if (
      !(error instanceof SlackApiError) ||
      error.code !== 'ratelimited' ||
      error.retryAfterMs === undefined ||
      error.retryAfterMs > MAX_READ_BACKOFF_MS
    ) {
      throw error
    }
    // Reissue only this read: restarting the scan can hit the same page limit indefinitely.
    await delay(error.retryAfterMs, undefined, { signal })
    return read(method, query)
  }
}

async function* pages(
  read: SlackHistoryReader,
  channelId: string,
  oldest: string,
  latest: string,
  root: string | undefined,
  signal?: AbortSignal,
  limit = '200'
): AsyncGenerator<{ ts: string; row: Record<string, unknown> }> {
  const method = root === undefined ? 'conversations.history' : 'conversations.replies'
  const cursors = new Set<string>()
  let cursor: string | undefined
  let boundary: string | undefined
  for (;;) {
    const page = await readPage(
      read,
      method,
      {
        channel: channelId,
        oldest,
        latest,
        limit,
        ...(root && { ts: root }),
        ...(cursor && { cursor })
      },
      signal
    )
    if (!Array.isArray(page.messages)) {
      throw new SlackApiError(method, 'invalid_response')
    }
    for (const row of page.messages) {
      if (!slackRecord(row) || !slackTimestamp(row.ts)) {
        throw new SlackApiError(method, 'invalid_response')
      }
      const ts = row.ts
      if (compareTs(ts, oldest) <= 0 || compareTs(ts, latest) >= 0) {
        continue
      }
      if (
        boundary === undefined ||
        (root ? compareTs(ts, boundary) > 0 : compareTs(ts, boundary) < 0)
      ) {
        boundary = ts
      }
      yield { ts, row }
    }
    const metadata = page.response_metadata
    const next = slackRecord(metadata) ? metadata.next_cursor : undefined
    if (typeof next === 'string' && next !== '') {
      if (cursors.has(next)) {
        throw new SlackApiError(method, 'invalid_pagination')
      }
      cursors.add(next)
      cursor = next
    } else if (page.has_more === true) {
      if (boundary === undefined) {
        throw new SlackApiError(method, 'invalid_pagination')
      }
      // History is newest first; thread replies are oldest first.
      if (root) {
        oldest = boundary
      } else {
        latest = boundary
      }
      boundary = undefined
      cursors.clear()
      cursor = undefined
    } else {
      return
    }
  }
}

async function* threadReplies(
  read: SlackHistoryReader,
  channelId: string,
  afterTs: string,
  throughExclusive: string,
  root: string,
  signal?: AbortSignal
) {
  try {
    for await (const reply of pages(read, channelId, afterTs, throughExclusive, root, signal)) {
      if (reply.ts !== root) {
        yield reply
      }
    }
  } catch (error) {
    if (!(error instanceof SlackApiError) || error.code !== 'thread_not_found') {
      throw error
    }
  }
}

function humanMessage(
  identity: SlackIdentity,
  channelId: string,
  ts: string,
  threadTs: string,
  row: Record<string, unknown>
): SlackMessage | undefined {
  const { user, text, subtype } = row
  if (
    row.type !== 'message' ||
    row.hidden === true ||
    row.bot_id ||
    row.app_id ||
    (subtype !== undefined &&
      subtype !== 'file_share' &&
      subtype !== 'me_message' &&
      subtype !== 'thread_broadcast' &&
      subtype !== 'reply_broadcast') ||
    !slackUserId(user) ||
    user === identity.botUserId ||
    typeof text !== 'string' ||
    !text.trim()
  ) {
    return undefined
  }
  const { workspaceId, ownerUserId } = identity
  const prefix = `slack:${workspaceId}:${channelId}:`
  return {
    eventId: `${prefix}${ts}`,
    threadId: `${prefix}${threadTs}`,
    messageTs: ts,
    senderUserId: user,
    isOwner:
      user === ownerUserId &&
      (row.user_team === workspaceId ||
        (identity.enterpriseId !== undefined && row.user_team === undefined)) &&
      (row.team === undefined || row.team === workspaceId),
    text,
    replyTo: { workspaceId, channelId, threadTs }
  }
}

export async function pollSlack(
  identity: SlackIdentity,
  read: SlackHistoryReader,
  {
    channelId,
    afterTs,
    threadRoots,
    throughTs = slackTimestampFromMs(Date.now() - SLACK_SETTLE_MS),
    signal,
    onMessage
  }: SlackPollInput
): Promise<string> {
  if (
    !slackChannelId(channelId) ||
    (afterTs !== '0' && !slackTimestamp(afterTs)) ||
    !slackTimestamp(throughTs)
  ) {
    throw new Error('Invalid Slack poll target or timestamp')
  }
  signal?.throwIfAborted()
  if (compareTs(throughTs, afterTs) <= 0) {
    return afterTs
  }
  const throughExclusive = nextTs(throughTs)
  const discoverAfter = discoveryCutoff(afterTs)
  const unseenRoots = new Set<string>()
  for (const root of threadRoots ?? []) {
    if (!slackTimestamp(root)) {
      throw new Error('Invalid Slack thread timestamp')
    }
    if (compareTs(root, throughTs) < 0) {
      unseenRoots.add(root)
    }
  }
  const scanRoots = new Set<string>()
  const pending = new Map<string, SlackMessage>()
  for await (const { ts, row } of pages(
    read,
    channelId,
    discoverAfter,
    throughExclusive,
    undefined,
    signal
  )) {
    if (row.thread_ts !== undefined && !slackTimestamp(row.thread_ts)) {
      throw new SlackApiError('conversations.history', 'invalid_response')
    }
    const root = row.thread_ts ?? ts
    const afterCheckpoint = compareTs(ts, afterTs) > 0
    if (root === ts) {
      const known = unseenRoots.delete(ts)
      if (
        slackTimestamp(row.latest_reply)
          ? compareTs(row.latest_reply, afterTs) > 0
          : known || (typeof row.reply_count === 'number' && row.reply_count > 0)
      ) {
        scanRoots.add(ts)
      }
    } else if (afterCheckpoint) {
      scanRoots.add(root)
    }
    if (afterCheckpoint) {
      const message = humanMessage(identity, channelId, ts, root, row)
      if (message) {
        pending.set(ts, message)
      }
    }
  }
  for (const root of unseenRoots) {
    scanRoots.add(root)
  }
  for (const root of scanRoots) {
    for await (const { ts, row } of threadReplies(
      read,
      channelId,
      afterTs,
      throughExclusive,
      root,
      signal
    )) {
      const message = humanMessage(identity, channelId, ts, root, row)
      if (message) {
        pending.set(ts, message)
      }
    }
  }
  // No callback may advance past a thread page that hasn't been fetched yet.
  for (const message of [...pending.values()].sort((a, b) => compareTs(a.messageTs, b.messageTs))) {
    signal?.throwIfAborted()
    await onMessage(message, message.messageTs)
  }
  signal?.throwIfAborted()
  return throughTs
}

/** One bounded slice of older roots. The caller keeps this checkpoint separate from live polling. */
export async function scanSlackOlderThreads(
  identity: SlackIdentity,
  read: SlackHistoryReader,
  { channelId, afterTs, throughTs, beforeRootTs, signal, onMessage }: SlackOlderThreadScan
): Promise<string | null> {
  if (
    !slackChannelId(channelId) ||
    !slackTimestamp(afterTs) ||
    !slackTimestamp(throughTs) ||
    (beforeRootTs !== undefined && !slackTimestamp(beforeRootTs))
  ) {
    throw new Error('Invalid Slack backfill target or timestamp')
  }
  signal?.throwIfAborted()
  const cutoff = discoveryCutoff(throughTs)
  if (compareTs(throughTs, afterTs) <= 0 || cutoff === '0.000000') {
    return null
  }
  const before = beforeRootTs ?? nextTs(cutoff)
  const throughExclusive = nextTs(throughTs)
  let rows = 0
  let threads = 0
  let checkpoint = before
  for await (const { ts, row } of pages(
    read,
    channelId,
    '0.000000',
    before,
    undefined,
    signal,
    String(OLDER_ROWS_PER_PASS)
  )) {
    if (compareTs(ts, checkpoint) >= 0) {
      throw new SlackApiError('conversations.history', 'invalid_pagination')
    }
    checkpoint = ts
    if (
      (row.thread_ts === undefined || row.thread_ts === ts) &&
      (slackTimestamp(row.latest_reply)
        ? compareTs(row.latest_reply, afterTs) > 0
        : typeof row.reply_count === 'number' && row.reply_count > 0)
    ) {
      threads++
      for await (const reply of threadReplies(
        read,
        channelId,
        afterTs,
        throughExclusive,
        ts,
        signal
      )) {
        const message = humanMessage(identity, channelId, reply.ts, ts, reply.row)
        if (message) {
          signal?.throwIfAborted()
          await onMessage(message)
        }
      }
    }
    if (++rows === OLDER_ROWS_PER_PASS || threads === OLDER_THREADS_PER_PASS) {
      return checkpoint
    }
  }
  return null
}
