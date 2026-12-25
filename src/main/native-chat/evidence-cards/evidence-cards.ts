// Keeps the progress and benchmark cards of each chat true. A journal commit only says that something
// may have changed: a card is redrawn from what the chat's rows say by then, and written only when it
// says something else. Which cards a chat has is read from its journal too, so none is stored.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  adaptReport,
  isKeptCurrent,
  reportOfCall,
  reportTemplate
} from '../../../shared/harness-bridge/present-report'
import {
  isSettled,
  saysEnded
} from '../../../shared/harness-bridge/report-templates/request-progress'
import { withTimeout } from '../../../shared/promise-timeout-fallback'
import { isPlainObject } from '../../../shared/view-spec/view-spec-check-state'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import {
  reportSummary,
  type SessionReportViews
} from '../agent-session-wire/structured-agent-session-report-views'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'
import { visualIdentity } from '../agent-session-wire/structured-agent-session-visuals'
import { userRequests, type RequestTurns } from '../check-plan/user-requests'
import { reportAsWritten, reportViewId } from './report-view-id'
import {
  leftBehind,
  recordsSinceNewestRequest,
  requestEvidence,
  type LatestRecords,
  type RequestEvidence
} from './request-evidence'

/** Two writes a second for one card at most. */
const WRITE_GAP_MS = 500
// Judging a large repository takes a while, and the tool waits four seconds for its answer.
export const CHECKS_LIMIT_MS = 2000
const MAX_FOLLOWED_CHATS = 64

type CardJournal = Pick<TurnObserverJournal, 'visitItemsWithLinkage'> &
  Pick<AgentSessionJournal, 'cursor' | 'item' | 'itemBody' | 'readSince'>
type ReportCall = { callId: string; report: unknown }
type ShownCard = { ok: true; viewId: string; version: number } | { ok: false }

export type EvidenceCardsDeps = {
  writer: (sessionId: string) => SessionReportViews
  /** The chat's journal, opened if it is closed. */
  journal: (sessionId: string) => Promise<CardJournal>
  checkPlan: {
    /** Settles once the chat's checklist row says what holds now. */
    refresh(sessionId: string): Promise<void>
    correctionIds(sessionId: string): readonly string[]
  }
  /** Whether the person lets the chat's agent show reports; null while nobody can tell, such as
   *  before a plugin's agent is known, which takes nothing back. */
  showsReports: (sessionId: string) => boolean | null
  logger: () => StructuredAgentSessionLogger
}

/** A report the chat already shows. */
export type EarlierReport = {
  viewId: string
  version: number
  title: string | undefined
  isKeptCurrent: boolean
  /** The card that the report of this call belongs on. */
  isOwnCard: boolean
}

/** The cards of one chat, for the agent's own tool. */
export type ChatCards = {
  /** Shows the card of the request this call belongs to, or brings the one it has up to date. Null
   *  when nobody asked for anything yet, so there is nothing to follow. */
  show(call: ReportCall, signal: AbortSignal): Promise<ShownCard | null>
  /** The card that holds the report of this call. */
  find(call: ReportCall): Promise<{ viewId: string; version: number } | null>
  /** Runs `show` with the reports that the request of this call already has, oldest first, and with
   *  nothing else shown this way in between. */
  beside<T>(call: ReportCall, show: (earlier: readonly EarlierReport[]) => Promise<T>): Promise<T>
  /** What the person lets the chat's agent do has changed. */
  accessChanged(): void
}

type Card = {
  viewId: string
  requestId: string
  report: unknown
  /** The last revision written or read here. */
  version: number
  /** What that revision says, once this host has written it. */
  content: string | null
  /** The view takes no more changes, so only the text above it gets a last version. */
  textOnly: boolean
}

type FollowedChat = {
  // weak so an idle-released journal is not kept alive by its cards
  journal: WeakRef<CardJournal>
  epoch: string
  sequence: number
  cards: Map<string, Card>
  /** Read at every commit while there is a card, so a record that comes late is known to be old. */
  evidence: Map<string, RequestEvidence>
  /** Null until the evidence is first read. */
  records: LatestRecords | null
  /** The person's last known decision about reports. */
  mayShow: boolean
  writtenAt: number
  /** A look is in line that has read nothing yet, so another would see the same. */
  lookDue: boolean
  work: Promise<unknown>
  /** Those of `beside`, apart from `work`, which they wait for themselves. */
  showing: Promise<unknown>
}

function cardViewId(sessionId: string, requestId: string, report: unknown): string {
  const template = reportTemplate(report)
  const title = template === 'benchmark.v1' && isPlainObject(report) ? report.title : ''
  return reportViewId([
    sessionId,
    requestId,
    'present',
    template,
    String(reportAsWritten(title)).trim()
  ])
}

const sameReport = (one: unknown, other: unknown): boolean =>
  JSON.stringify(reportAsWritten(one)) === JSON.stringify(reportAsWritten(other))

const requestOfTurn = (requests: readonly RequestTurns[], turnItemId: string | null) =>
  requests.find(({ turns }) => turns.some(({ itemId }) => itemId === turnItemId))?.id ?? null

/** The card this report belongs on, if the chat shows it already. */
function cardInJournal(
  journal: CardJournal,
  sessionId: string,
  requestId: string,
  report: unknown
): Card | null {
  const viewId = cardViewId(sessionId, requestId, report)
  const body = journal.itemBody(agentJournalItemKey(visualIdentity(viewId)))
  return body?.kind === 'visual'
    ? { viewId, requestId, report, version: body.version, content: null, textOnly: false }
    : null
}

const hasEnded = (journal: CardJournal, viewId: string): boolean =>
  saysEnded(reportSummary(journal, viewId) ?? '')

export class EvidenceCards {
  private readonly chats = new Map<string, FollowedChat>()

  constructor(private readonly deps: EvidenceCardsDeps) {}

  /** One journal commit, or a journal that was just opened. */
  observe(sessionId: string, journal: CardJournal | undefined): void {
    if (!journal) {
      return
    }
    try {
      const chat = this.follow(sessionId, journal)
      if (chat.cards.size > 0) {
        this.readEvidence(sessionId, chat)
        this.lookSoon(sessionId, chat)
      } else {
        // Nothing reads the rows meanwhile, so the next card starts from their history again.
        chat.records = null
      }
    } catch (error) {
      // A card is an extra: a commit's own delivery must never fail for it.
      this.warn(sessionId, error)
    }
  }

  of(sessionId: string): ChatCards {
    return {
      show: async (call, signal) => {
        const asked = adaptReport(call.report)
        if (asked.ok && asked.asksForChecks) {
          await withTimeout(this.deps.checkPlan.refresh(sessionId), CHECKS_LIMIT_MS, undefined)
        }
        const chat = this.follow(sessionId, await this.deps.journal(sessionId))
        return this.inOrder(chat, () => this.show(sessionId, chat, call, signal))
      },
      find: async (call) => {
        const chat = this.follow(sessionId, await this.deps.journal(sessionId))
        return this.inOrder(chat, async () => {
          const card = this.requests(sessionId, chat)
            .map(({ id }) => chat.cards.get(cardViewId(sessionId, id, call.report)))
            .findLast((each) => each !== undefined && sameReport(each.report, call.report))
          return card ? { viewId: card.viewId, version: card.version } : null
        })
      },
      beside: async (call, show) => {
        const journal = await this.deps.journal(sessionId)
        const chat = this.follow(sessionId, journal)
        const done = chat.showing.then(() =>
          show(this.earlierReports(sessionId, chat, journal, call))
        )
        chat.showing = done.catch(() => {})
        return done
      },
      accessChanged: () => this.observe(sessionId, this.chats.get(sessionId)?.journal.deref())
    }
  }

  /** The chat as this host follows it. A new or replaced journal says itself which cards it has. */
  private follow(sessionId: string, journal: CardJournal): FollowedChat {
    const { epoch, sequence } = journal.cursor()
    const known = this.chats.get(sessionId)
    if (known?.journal.deref() === journal && known.epoch === epoch && known.sequence <= sequence) {
      known.sequence = sequence
      return known
    }
    const chat: FollowedChat = {
      journal: new WeakRef(journal),
      epoch,
      sequence,
      cards: new Map(),
      evidence: new Map(),
      records: null,
      mayShow: known?.mayShow ?? true,
      writtenAt: known?.writtenAt ?? 0,
      lookDue: false,
      work: known?.work ?? Promise.resolve(),
      showing: known?.showing ?? Promise.resolve()
    }
    this.findCards(sessionId, chat, journal)
    this.chats.delete(sessionId)
    this.chats.set(sessionId, chat)
    for (const oldest of [...this.chats.keys()].slice(0, -MAX_FOLLOWED_CHATS)) {
      this.chats.delete(oldest)
    }
    return chat
  }

  private findCards(sessionId: string, chat: FollowedChat, journal: CardJournal): void {
    const calls: { report: unknown; turnItemId: string }[] = []
    journal.visitItemsWithLinkage((_itemId, _sequence, body, { turnScope }) => {
      if (
        body.kind === 'tool-call' &&
        body.name === 'present' &&
        turnScope?.kind === 'turn' &&
        isKeptCurrent(reportTemplate(body.input))
      ) {
        const report = reportOfCall(body.input)
        if (adaptReport(report).ok) {
          calls.push({ report, turnItemId: turnScope.turnItemId })
        }
      }
    })
    if (calls.length === 0) {
      return
    }
    const requests = this.requests(sessionId, chat)
    for (const { report, turnItemId } of calls) {
      const requestId = requestOfTurn(requests, turnItemId)
      const card = requestId && cardInJournal(journal, sessionId, requestId, report)
      if (card && !hasEnded(journal, card.viewId)) {
        chat.cards.set(card.viewId, card)
      }
    }
  }

  private requests(sessionId: string, chat: FollowedChat): RequestTurns[] {
    const journal = chat.journal.deref()
    return journal ? userRequests(journal, this.deps.checkPlan.correctionIds(sessionId)) : []
  }

  private readEvidence(sessionId: string, chat: FollowedChat): void {
    const journal = chat.journal.deref()
    if (!journal) {
      return
    }
    const requests = this.requests(sessionId, chat)
    chat.records ??= recordsSinceNewestRequest(journal, requests)
    chat.evidence = requestEvidence(journal, requests, chat.records)
    const newest = requests.at(-1)?.id
    const own = newest !== undefined && chat.evidence.get(newest)
    chat.mayShow = this.deps.showsReports(sessionId) ?? chat.mayShow
    if (own && !chat.mayShow) {
      chat.evidence.set(newest, leftBehind(own, 'turned-off'))
    }
  }

  private lookSoon(sessionId: string, chat: FollowedChat): void {
    if (chat.lookDue) {
      return
    }
    chat.lookDue = true
    this.inOrder(chat, async () => {
      await this.writeGap(chat)
      chat.lookDue = false
      if (this.chats.get(sessionId) === chat && chat.journal.deref()) {
        this.readEvidence(sessionId, chat)
        for (const card of chat.cards.values()) {
          await this.bringUpToDate(sessionId, chat, card)
        }
      }
    }).catch((error: unknown) => this.warn(sessionId, error))
  }

  private async show(
    sessionId: string,
    chat: FollowedChat,
    { callId, report }: ReportCall,
    signal: AbortSignal
  ): Promise<ShownCard | null> {
    this.readEvidence(sessionId, chat)
    const journal = chat.journal.deref()
    const requestId = this.requestOfCall(sessionId, chat, callId)
    if (!journal || requestId === null) {
      return null
    }
    const known = chat.evidence.get(requestId)
    if (!known || known.standing.ended) {
      return { ok: false }
    }
    const viewId = cardViewId(sessionId, requestId, report)
    const shown = chat.cards.get(viewId) ?? cardInJournal(journal, sessionId, requestId, report)
    if (shown) {
      await this.writeGap(chat)
      signal.throwIfAborted()
      const next = { ...shown, report }
      if (!(await this.bringUpToDate(sessionId, chat, next)) || next.textOnly) {
        return { ok: false }
      }
      chat.cards.set(viewId, next)
      return { ok: true, viewId, version: next.version }
    }
    const drawn = adaptReport(report, known.checks, known.standing)
    if (!drawn.ok) {
      return { ok: false }
    }
    const { spec, summary } = drawn
    const opened = await this.deps.writer(sessionId).open({ viewId, spec, summary, signal })
    if (opened.ok) {
      const content = JSON.stringify([spec, summary])
      const { version } = opened
      chat.writtenAt = Date.now()
      chat.cards.set(viewId, {
        viewId,
        requestId,
        report,
        version,
        content,
        textOnly: false
      })
      this.lookSoon(sessionId, chat)
    }
    return opened
  }

  /** The request whose turn made this call, or the newest one while the call has no row. */
  private requestOfCall(sessionId: string, chat: FollowedChat, callId: string): string | null {
    let turnItemId: string | null = null
    chat.journal.deref()?.visitItemsWithLinkage((_itemId, _sequence, body, { turnScope }) => {
      if (body.kind === 'tool-call' && body.callId === callId && turnScope?.kind === 'turn') {
        turnItemId = turnScope.turnItemId
      }
    })
    const requests = this.requests(sessionId, chat)
    return requestOfTurn(requests, turnItemId) ?? requests.at(-1)?.id ?? null
  }

  /** Read from the chat's rows, so a restart or a new connection changes nothing about it. */
  private earlierReports(
    sessionId: string,
    chat: FollowedChat,
    journal: CardJournal,
    { callId, report }: ReportCall
  ): EarlierReport[] {
    const requestId = this.requestOfCall(sessionId, chat, callId)
    const request = this.requests(sessionId, chat).find(({ id }) => id === requestId)
    if (!request) {
      return []
    }
    const ownCard = isKeptCurrent(reportTemplate(report))
      ? cardViewId(sessionId, request.id, report)
      : null
    const turns = new Set(request.turns.map(({ itemId }) => itemId))
    const reports: EarlierReport[] = []
    journal.visitItemsWithLinkage((_itemId, _sequence, body, { turnScope }) => {
      if (
        body.kind === 'visual' &&
        turnScope?.kind === 'turn' &&
        turns.has(turnScope.turnItemId) &&
        // A view the agent opened with `quirky view` has no summary of ours.
        reportSummary(journal, body.viewId) !== null
      ) {
        const { viewId, version, title } = body
        reports.push({
          viewId,
          version,
          title,
          isKeptCurrent: chat.cards.has(viewId),
          isOwnCard: viewId === ownCard
        })
      }
    })
    return reports
  }

  /** False when the card could not be written. One that can't change any more is given up here. */
  private async bringUpToDate(
    sessionId: string,
    chat: FollowedChat,
    card: Card,
    isRetry = false
  ): Promise<boolean> {
    const { viewId } = card
    const writer = this.deps.writer(sessionId)
    const known = chat.evidence.get(card.requestId)
    const drawn = known && adaptReport(card.report, known.checks, known.standing)
    if (!known || !drawn?.ok) {
      chat.cards.delete(viewId)
      return false
    }
    const { spec, summary } = drawn
    const content = JSON.stringify([spec, summary])
    if (content !== card.content && !card.textOnly) {
      const expectedVersion = card.version
      const written = await writer.revise({ viewId, spec, summary, expectedVersion })
      if (written.ok) {
        card.content = content
        card.version = written.version
        chat.writtenAt = Date.now()
      } else if (written.reason === 'stale-version' && !isRetry) {
        card.version = (await writer.version(viewId)) ?? expectedVersion
        this.readEvidence(sessionId, chat)
        return this.bringUpToDate(sessionId, chat, card, true)
      } else if (written.reason === 'unwritable') {
        return false
      } else if (written.reason === 'not-found' || written.reason === 'asks') {
        chat.cards.delete(viewId)
        return false
      } else {
        card.textOnly = true
      }
    }
    if (card.textOnly && content !== card.content && isSettled(known.checks, known.standing)) {
      await writer.summarize({ viewId, summary })
      card.content = content
      chat.writtenAt = Date.now()
    }
    if (known.standing.ended) {
      chat.cards.delete(viewId)
    }
    return true
  }

  private async writeGap(chat: FollowedChat): Promise<void> {
    const waitMs = chat.writtenAt + WRITE_GAP_MS - Date.now()
    if (waitMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, Math.min(waitMs, WRITE_GAP_MS)).unref()
      })
    }
  }

  /** Work for one chat runs in order, so an older look can't land over a newer one. */
  private inOrder<T>(chat: FollowedChat, work: () => Promise<T>): Promise<T> {
    const done = chat.work.then(work)
    chat.work = done.catch(() => {})
    return done
  }

  private warn(sessionId: string, error: unknown): void {
    this.deps.logger().warn('keeping a chat’s cards current failed', {
      scope: 'evidence-cards',
      sessionId,
      error
    })
  }
}
