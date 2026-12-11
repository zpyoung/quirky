import { z } from 'zod'
import { waitForEvent } from '../public-cli/wait-for-event'
import type { RuntimeRpcSuccess } from '../runtime/types'
import type { PublicEvent } from '../../shared/public-rpc/public-events'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { ChatHistoryResultSchema } from '../../shared/public-rpc/public-methods/chat'
import { publicCallOptions, readStatusSessions, type ChatClient } from './chat-mutation-envelope'

type ChatHistoryPage = z.infer<typeof ChatHistoryResultSchema>['page']
type ChatHistoryItem = ChatHistoryPage['items'][number]
type SendTurn = { turnId: string; turnItemId: string }

const TURN_LOOKUP_PAGE_SIZE = 50
const LEGACY_TURN_LOOKUP = { budgetMs: 3_000, intervalMs: 250 }
const TURN_STATUS = new Map([
  ['turn.finished', 'finished'],
  ['turn.failed', 'failed'],
  ['turn.needs-input', 'needs-input']
])
const SendReceiptSchema = z.object({
  clientMessageId: z.string().optional(),
  turnId: z.string().nullable().optional(),
  queuedMessageId: z.string().nullable().optional(),
  turnItemId: z.string().optional()
})
const ReceiptEpochSchema = z.object({ cursor: z.object({ epoch: z.string() }) })

export async function waitForChatSend(
  client: ChatClient,
  sessionId: string,
  send: () => Promise<{ response: RuntimeRpcSuccess<unknown>; value: unknown }>,
  timeoutMs: number
) {
  let deliverFrame: (frame: unknown) => void = () => {}
  const tracker = createSendTurnTracker(client, sessionId, {
    priorTurnIds: await readRecentTurnIds(client, sessionId).catch(() => new Set<string>()),
    ...LEGACY_TURN_LOOKUP,
    redeliver: (event) => deliverFrame(event)
  })
  const deadline = Date.now() + timeoutMs
  try {
    const { result, event } = await waitForEvent(
      {
        stream: (method, params, onFrame, options) => {
          deliverFrame = onFrame
          return client.stream(method, params, onFrame, options)
        }
      },
      {
        topics: ['chat'],
        timeoutMs,
        match: (event) =>
          TURN_STATUS.has(event.type) && event.data.sessionId === sessionId && tracker.offer(event)
      },
      async () => {
        const { response, value } = await send()
        const data = SendReceiptSchema.safeParse(value).data
        const epoch =
          data?.queuedMessageId === undefined
            ? undefined
            : ReceiptEpochSchema.safeParse(response.result).data?.cursor.epoch
        const turnItemId = data?.turnItemId
        tracker.accepted(
          data?.clientMessageId,
          data?.turnId,
          epoch === undefined
            ? undefined
            : {
                epoch,
                ...(turnItemId === undefined ? {} : { turnItemId }),
                waitBudgetMs: Math.max(0, deadline - Date.now())
              }
        )
        return { response, clientMessageId: data?.clientMessageId ?? null, epoch }
      }
    )
    const lastAssistantMessage =
      result.epoch === undefined
        ? ((await readStatusSessions(client)).find((row) => row.sessionId === sessionId)
            ?.lastAssistantMessage ?? null)
        : await readTurnAnswer(client, sessionId, result.epoch, tracker.turnItemId)
    return {
      response: result.response,
      fields: {
        sessionId,
        clientMessageId: result.clientMessageId,
        turnId:
          result.epoch === undefined && typeof event.data.turnId === 'string'
            ? event.data.turnId
            : tracker.turnId,
        status: TURN_STATUS.get(event.type),
        requestId: typeof event.data.requestId === 'string' ? event.data.requestId : undefined,
        lastAssistantMessage
      }
    }
  } finally {
    tracker.finish()
  }
}

async function readTailPage(
  client: ChatClient,
  sessionId: string,
  bound?: { signal: AbortSignal; timeoutMs: number }
): Promise<ChatHistoryPage | null> {
  const response = await client.call<unknown>(
    'agentSession.history',
    { sessionId, direction: 'tail', limit: TURN_LOOKUP_PAGE_SIZE },
    { ...publicCallOptions(), ...bound }
  )
  const parsed = ChatHistoryResultSchema.safeParse(response.result)
  return parsed.success ? parsed.data.page : null
}

async function readTurnAnswer(
  client: ChatClient,
  sessionId: string,
  epoch: string | undefined,
  turnItemId: string | undefined
): Promise<string | null> {
  if (!epoch || !turnItemId) {
    return null
  }
  const page = await readTailPage(client, sessionId).catch(() => null)
  if (page?.epoch !== epoch) {
    return null
  }
  for (let i = page.items.length - 1; i >= 0; i -= 1) {
    const item = page.items[i]
    if (
      item &&
      item.agentId === undefined &&
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === turnItemId &&
      item.body.kind === 'message' &&
      item.body.role === 'assistant'
    ) {
      return (
        item.body.blocks
          ?.flatMap((block) =>
            block.type === 'text' && block.text !== undefined ? [block.text] : []
          )
          .join('\n') || null
      )
    }
  }
  return null
}

function turnRecord(item: ChatHistoryItem) {
  const { body } = item
  const record = body.kind === 'turn' ? body : body.turnLifecycle
  return record?.turnId === undefined
    ? null
    : { turnItemId: item.itemId, turnId: record.turnId, userItemId: record.userItemId }
}

/** The ids of the turns the newest journal rows record; a session with no turn yet has none. */
export async function readRecentTurnIds(
  client: ChatClient,
  sessionId: string
): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const item of (await readTailPage(client, sessionId))?.items ?? []) {
    const record = turnRecord(item)
    if (record) {
      ids.add(record.turnId)
    }
  }
  return ids
}

/**
 * The turn that answers a message, from the journal rows: the turn record that names the message
 * as its opener, or the turn the message row is scoped to (a steer joins the running turn). Null
 * until the host has opened that turn.
 */
function turnIdOfMessage(
  items: readonly ChatHistoryItem[],
  clientMessageId: string,
  exact?: { providerItemId?: string | null }
): SendTurn | null {
  const messageKey = agentJournalSubmissionKey(clientMessageId)
  const records = items.flatMap((item) =>
    exact && item.agentId !== undefined ? [] : (turnRecord(item) ?? [])
  )
  const scope = items.find((item) => item.itemId === messageKey)?.turnScope
  if (exact && scope?.kind === 'turn') {
    return records.find((record) => record.turnItemId === scope.turnItemId) ?? null
  }
  let opened: SendTurn | null = null
  for (const record of records) {
    if (
      record.userItemId === messageKey ||
      (exact?.providerItemId != null && record.userItemId === exact.providerItemId)
    ) {
      if (!exact) {
        return record
      }
      if (opened !== null) {
        return null
      }
      opened = record
    }
  }
  if (opened !== null) {
    return opened
  }
  return scope?.kind === 'turn'
    ? (records.find((record) => record.turnItemId === scope.turnItemId) ?? null)
    : null
}

/**
 * One journal read, or null when it fails, `ms` elapse or `signal` aborts. The read is cancelled in
 * the last two cases, and its own timeout lets the transport release the socket and timer even
 * when a transport cannot cancel, so nothing it holds outlives the budget.
 */
async function readTailWithin(
  client: ChatClient,
  sessionId: string,
  ms: number,
  signal: AbortSignal | undefined
): Promise<ChatHistoryPage | null> {
  const expiry = AbortSignal.timeout(Math.max(0, ms))
  return await readTailPage(client, sessionId, {
    signal: signal === undefined ? expiry : AbortSignal.any([signal, expiry]),
    timeoutMs: Math.max(1, Math.ceil(ms))
  }).catch(() => null)
}

/**
 * Polls the journal until the turn that answers `clientMessageId` exists, `budgetMs` elapses or
 * `signal` aborts. The request still in flight when the lookup ends is cancelled, so nothing it
 * holds keeps the process alive past the budget. Used by older hosts and by explicit waits for a
 * turn not yet opened. An accepted send must not be repeated.
 */
async function awaitMessageTurn(
  client: ChatClient,
  sessionId: string,
  clientMessageId: string,
  options: {
    budgetMs: number
    intervalMs: number
    signal?: AbortSignal
    epoch?: string
  }
): Promise<SendTurn | null> {
  const deadline = Date.now() + options.budgetMs
  for (;;) {
    const page = await readTailWithin(client, sessionId, deadline - Date.now(), options.signal)
    let turn: SendTurn | null = null
    if (page && options.epoch !== undefined) {
      if (page.epoch !== options.epoch) {
        return null
      }
      const submission = page.submissions?.find(
        (entry) => entry.clientMessageId === clientMessageId
      )
      if (submission?.dispatchState === 'accepted') {
        turn = turnIdOfMessage(page.items, submission.clientMessageId, submission)
      }
    } else if (page) {
      turn = turnIdOfMessage(page.items, clientMessageId)
    }
    if (
      turn !== null ||
      options.signal?.aborted === true ||
      Date.now() + options.intervalMs > deadline
    ) {
      return turn
    }
    await new Promise<void>((resolve) => setTimeout(resolve, options.intervalMs))
  }
}

export async function awaitMessageTurnId(
  client: ChatClient,
  sessionId: string,
  clientMessageId: string,
  options: { budgetMs: number; intervalMs: number; signal?: AbortSignal } = LEGACY_TURN_LOOKUP
): Promise<string | null> {
  return (await awaitMessageTurn(client, sessionId, clientMessageId, options))?.turnId ?? null
}

/**
 * Holds events that may arrive before the receipt or the journal link. With a current receipt
 * only a matching turn in its journal epoch, or a refusal under the send's own key, can settle
 * the wait. Older peers retain the pre-receipt status and history fallback.
 *
 * `redeliver` feeds each held event back to the caller's event loop after the lookup ends, so
 * `offer` judges it again.
 */
export function createSendTurnTracker(
  client: ChatClient,
  sessionId: string,
  options: {
    priorTurnIds: ReadonlySet<string>
    budgetMs: number
    intervalMs: number
    redeliver?: (event: PublicEvent) => void
  }
) {
  const turnIds = new Set<string>()
  let turnId: string | null = null
  let turnItemId: string | undefined
  let messageKey: string | undefined
  let lookupEnded = false
  let receiptEpoch: string | undefined
  const lookupAbort = new AbortController()
  const held: PublicEvent[] = []

  const turnIdOf = (event: PublicEvent) =>
    typeof event.data.turnId === 'string' ? event.data.turnId : undefined

  const judge = (event: PublicEvent): boolean => {
    const eventTurnId = turnIdOf(event)
    if (receiptEpoch !== undefined) {
      return (
        event.data.epoch === receiptEpoch &&
        ((turnItemId !== undefined &&
          event.data.requestItemId === turnItemId &&
          eventTurnId === turnId) ||
          (turnId === null &&
            messageKey !== undefined &&
            event.type === 'turn.failed' &&
            event.data.requestItemId === messageKey &&
            eventTurnId === messageKey))
      )
    }
    return eventTurnId === undefined
      ? event.type === 'turn.needs-input' || turnId === null
      : turnIds.has(eventTurnId) || (turnId === null && !options.priorTurnIds.has(eventTurnId))
  }

  const endLookup = (found: string | null, itemId?: string): void => {
    turnItemId = itemId
    if (found !== null) {
      turnId = found
      turnIds.add(found)
    }
    lookupEnded = true
    held.splice(0).forEach((event) => options.redeliver?.(event))
  }

  return {
    get turnId() {
      return turnId
    },
    get turnItemId() {
      return turnItemId
    },
    /** True when `event` settles this send; otherwise it is dropped, or held until the lookup ends. */
    offer(event: PublicEvent): boolean {
      const eventTurnId = turnIdOf(event)
      if (lookupEnded || turnIds.has(eventTurnId ?? '')) {
        return judge(event)
      }
      if (receiptEpoch !== undefined && (event.data.epoch !== receiptEpoch || !eventTurnId)) {
        return false
      }
      if (held.length === 256) {
        held.shift()
      }
      held.push(event)
      return false
    },
    /** Starts looking for the turn of the accepted message; stops at `finish`. */
    accepted(
      clientMessageId: string | undefined,
      reportedTurn?: string | null,
      receipt?: { epoch: string; turnItemId?: string; waitBudgetMs: number }
    ): void {
      if (lookupAbort.signal.aborted) {
        return
      }
      receiptEpoch = receipt?.epoch
      if (clientMessageId === undefined) {
        return endLookup(reportedTurn ?? null)
      }
      messageKey = agentJournalSubmissionKey(clientMessageId)
      turnIds.add(messageKey)
      if (reportedTurn !== undefined && (receipt ? receipt.turnItemId !== undefined : true)) {
        return endLookup(reportedTurn, receipt?.turnItemId)
      }
      if (receipt) {
        const refused = held.find((event) => judge(event))
        if (refused) {
          options.redeliver?.(refused)
          return
        }
      }
      void awaitMessageTurn(client, sessionId, clientMessageId, {
        budgetMs: receipt?.waitBudgetMs ?? options.budgetMs,
        intervalMs: options.intervalMs,
        signal: lookupAbort.signal,
        ...(receipt ? { epoch: receipt.epoch } : {})
      }).then((turn) => endLookup(turn?.turnId ?? null, turn?.turnItemId))
    },
    finish(): void {
      lookupAbort.abort()
    }
  }
}
