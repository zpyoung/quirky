import type { z } from 'zod'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import type { PublicEvent } from '../../shared/public-rpc/public-events'
import { ChatHistoryResultSchema } from '../../shared/public-rpc/public-methods/chat'
import { publicCallOptions, type ChatClient } from './chat-mutation-envelope'

type ChatHistoryPage = z.infer<typeof ChatHistoryResultSchema>['page']
type ChatHistoryItem = ChatHistoryPage['items'][number]

const TURN_LOOKUP_PAGE_SIZE = 50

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

function turnRecord(item: ChatHistoryItem) {
  const { body } = item
  const record = body.kind === 'turn' ? body : body.turnLifecycle
  return record?.turnId === undefined
    ? null
    : { itemId: item.itemId, turnId: record.turnId, userItemId: record.userItemId }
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

/** `confirmed` is false while the turn is only the one that was running when the host handed the
 *  message over: until the agent answers, it may still run the message as a turn of its own. */
type MessageTurn = { turnId: string; confirmed: boolean }

/**
 * The turn that answers a message, from the journal rows: the turn record that names the message
 * as its opener, or the turn the message row is scoped to (a steer joins the running turn). Null
 * until the host has opened that turn.
 */
function turnOfMessage(page: ChatHistoryPage, clientMessageId: string): MessageTurn | null {
  const messageKey = agentJournalSubmissionKey(clientMessageId)
  const submission = page.submissions?.find((entry) => entry.clientMessageId === clientMessageId)
  const openerKeys = [messageKey, submission?.providerItemId]
  const records = page.items.flatMap((item) => turnRecord(item) ?? [])
  const opened = records.find(
    (record) => record.userItemId !== undefined && openerKeys.includes(record.userItemId)
  )
  if (opened) {
    return { turnId: opened.turnId, confirmed: true }
  }
  const scope = page.items.find((item) => item.itemId === messageKey)?.turnScope
  const joined =
    scope?.kind === 'turn'
      ? records.find((record) => record.itemId === scope.turnItemId)
      : undefined
  // an older host sends no submissions, so its scope is all there is to go by
  return joined
    ? { turnId: joined.turnId, confirmed: submission?.dispatchState !== 'pending' }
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

type TurnLookupOptions = { budgetMs: number; intervalMs: number; signal?: AbortSignal }

/**
 * Polls the journal until the turn that answers `clientMessageId` is confirmed, `budgetMs` elapses
 * or `signal` aborts. The request still in flight when the lookup ends is cancelled, so nothing it
 * holds keeps the process alive past the budget. The host accepts a send before it opens the turn,
 * so the send result cannot carry the turn id. Without a confirmed turn, the last unconfirmed one
 * seen, or null: a read that fails or outlasts the budget counts as not yet, because the message is
 * already accepted and must not be sent again.
 */
async function awaitMessageTurn(
  client: ChatClient,
  sessionId: string,
  clientMessageId: string,
  options: TurnLookupOptions
): Promise<MessageTurn | null> {
  const deadline = Date.now() + options.budgetMs
  let seen: MessageTurn | null = null
  for (;;) {
    const page = await readTailWithin(client, sessionId, deadline - Date.now(), options.signal)
    seen = (page && turnOfMessage(page, clientMessageId)) ?? seen
    if (
      seen?.confirmed === true ||
      options.signal?.aborted === true ||
      Date.now() + options.intervalMs > deadline
    ) {
      return seen
    }
    await new Promise<void>((resolve) => setTimeout(resolve, options.intervalMs))
  }
}

/** The id of the turn that answers `clientMessageId`, or null when none is confirmed in time. */
export async function awaitMessageTurnId(
  client: ChatClient,
  sessionId: string,
  clientMessageId: string,
  options: TurnLookupOptions
): Promise<string | null> {
  const turn = await awaitMessageTurn(client, sessionId, clientMessageId, options)
  return turn?.confirmed === true ? turn.turnId : null
}

/**
 * Decides which turn events belong to one send. Until the journal lookup for the accepted message
 * ends, events are held back, because any turn not in the journal before the send could be it, and
 * an event can arrive before the send's own reply does. Once the lookup ends, a found turn is
 * matched by id; with none found, a turn that was not in the journal before the send may be it. An
 * event naming no turn that asks for input always counts, and a finish or failure naming none only
 * when no turn was found. A refused send settles under its own message key at once. An end of a turn
 * the lookup saw but could not confirm is judged after one more journal read.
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
  let unconfirmed: { clientMessageId: string; turnId: string } | null = null
  let lookupEnded = false
  const lookupAbort = new AbortController()
  const held: PublicEvent[] = []

  const turnIdOf = (event: PublicEvent) =>
    typeof event.data.turnId === 'string' ? event.data.turnId : undefined

  const judge = (event: PublicEvent): boolean => {
    const eventTurnId = turnIdOf(event)
    return eventTurnId === undefined
      ? event.type === 'turn.needs-input' || turnId === null
      : turnIds.has(eventTurnId) || (turnId === null && !options.priorTurnIds.has(eventTurnId))
  }

  const endLookup = (found: string | null): void => {
    if (found !== null) {
      turnId = found
      turnIds.add(found)
    }
    lookupEnded = true
    held.splice(0).forEach((event) => options.redeliver?.(event))
  }

  /** The host reports a turn's end once no send is pending, so the read shows where this one went;
   *  one that shows nothing leaves the turn it was handed to. */
  const confirmTurn = async (
    event: PublicEvent,
    candidate: { clientMessageId: string; turnId: string }
  ): Promise<void> => {
    const page = await readTailWithin(client, sessionId, options.budgetMs, lookupAbort.signal)
    const turn = (page && turnOfMessage(page, candidate.clientMessageId)) ?? null
    if (turn === null || turn.confirmed) {
      held.push(event)
      endLookup(turn?.turnId ?? candidate.turnId)
    }
  }

  return {
    get turnId() {
      return turnId
    },
    /** True when `event` settles this send; otherwise it is dropped, or held until the lookup ends. */
    offer(event: PublicEvent): boolean {
      const eventTurnId = turnIdOf(event)
      if (lookupEnded && turnId === null && unconfirmed && eventTurnId === unconfirmed.turnId) {
        void confirmTurn(event, unconfirmed)
        return false
      }
      if (lookupEnded || turnIds.has(eventTurnId ?? '')) {
        return judge(event)
      }
      held.push(event)
      return false
    },
    /** Starts looking for the turn of the accepted message; stops at `finish`. */
    accepted(clientMessageId: string | undefined): void {
      if (clientMessageId === undefined) {
        endLookup(null)
        return
      }
      turnIds.add(agentJournalSubmissionKey(clientMessageId))
      void awaitMessageTurn(client, sessionId, clientMessageId, {
        ...options,
        signal: lookupAbort.signal
      }).then((turn) => {
        if (turn && !turn.confirmed) {
          unconfirmed = { clientMessageId, turnId: turn.turnId }
        }
        endLookup(turn?.confirmed === true ? turn.turnId : null)
      })
    },
    finish(): void {
      lookupAbort.abort()
    }
  }
}
