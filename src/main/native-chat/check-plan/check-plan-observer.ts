// Keeps a chat's checklist row true. It reads journal commits for what may change it (a turn, a
// check's run, a CI verdict) and writes one row, moved to the turn that changed what it says.

import type {
  AgentJournalItemBody,
  AgentJournalToolCallItem
} from '../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import { readChatReviewNotice, type ChatReviewLink } from '../../../shared/native-chat-review'
import {
  readVerificationChecklist,
  VERIFICATION_CHECKS_PRESENTATION,
  type VerificationChecklist
} from '../../../shared/verification-checklist'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import { shellCommandOf } from '../agent-session-timeline/test-result-derivation'
import { holdsBackgroundTask, runEnding } from './background-run-ending'
import type { CheckPlanJournal } from './check-corrections'
import type { CheckPlanService } from './check-plan-service'
import { addsNothing } from './checklist-revision'
import { appendChecklistRow, type ChecklistTurn } from './checklist-row'
import type { JudgedMoment } from './completion-claims'
import { callsAfterTurn } from './journal-at-turn-end'
import { shownClaims, withLeft, type PublishedRow } from './followed-claims'
import { callFolder, mayHaveMovedShell } from './shell-folder'

export type CheckPlanObserverDeps = {
  service: CheckPlanService
  fence: (sessionId: string) => number
  logger: StructuredAgentSessionLogger
  /** False when this process may not write the journal. */
  canWrite?: () => boolean
  /** Adds how a correction went and what the agent claimed, and holds back what a correction works
   *  on until the turn ends. */
  withOutcome?: (
    sessionId: string,
    checklist: VerificationChecklist,
    moment: JudgedMoment
  ) => VerificationChecklist | Promise<VerificationChecklist>
  /** A row that a later turn replaces, as it is left. */
  replaced?: (sessionId: string, checklist: VerificationChecklist) => VerificationChecklist
  /** Tests drive this; production takes the default. */
  ciPollMs?: number
  /** A CI read landed for this chat; the host may resume it from that result. */
  afterCiRead?: (sessionId: string, review: ChatReviewLink) => Promise<void> | void
}

// weak so an idle-released journal is not kept alive by the observer
type SessionState = {
  journalRef: WeakRef<CheckPlanJournal>
  epoch: string
  sequence: number
  turn: ChecklistTurn | null
  running: boolean
  /** Told when the turn ends. */
  waiting: Set<() => void>
  /** Shell calls whose command hasn't been seen to end. */
  calls: Set<string>
  /** The rows of what the agent left running in the background. */
  tasks: Set<string>
  row: PublishedRow | null
  /** The replaced rows whose claims still gather what becomes of their checks, oldest first. */
  left: PublishedRow[]
  review: ChatReviewLink | null
  /** What each review notice said when it was last read. */
  notices: Map<string, string>
  ciPoll: NodeJS.Timeout | undefined
  ciPollUntil: number
  work: Promise<void>
  /** The refresh that is last in line and has read nothing yet, so another would say the same. */
  lastRefresh: symbol | null
}

const MAX_OBSERVED_SESSIONS = 64
const CI_POLL_MS = 45_000
const CI_POLL_WINDOW_MS = 30 * 60_000
const UNSEEN_ENDING: AgentJournalToolCallItem = {
  kind: 'tool-call',
  name: '',
  input: null,
  state: 'failed',
  endedAs: 'unverifiable'
}

function saidBy({ presentation, text }: Extract<AgentJournalItemBody, { kind: 'status' }>): string {
  return `${presentation}\n${text}`
}

export class CheckPlanObserver {
  private readonly states = new Map<string, SessionState>()
  private readonly pending = new Set<Promise<void>>()

  constructor(private readonly deps: CheckPlanObserverDeps) {}

  /** Resolves once everything started so far has finished. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all(this.pending)
    }
  }

  /** Resolves once the chat's turn has ended here, or after `limitMs`. An agent can say it is done
   *  before the journal has its last calls, and would be told about checks that still run. */
  turnEnded(sessionId: string, limitMs: number): Promise<void> {
    const state = this.states.get(sessionId)
    if (!state?.running) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const limit = setTimeout(resolve, limitMs)
      state.waiting.add(() => {
        clearTimeout(limit)
        resolve()
      })
    })
  }

  /** The chat's journal, while this host has it open. */
  journal(sessionId: string): CheckPlanJournal | null {
    return this.states.get(sessionId)?.journalRef.deref() ?? null
  }

  /** Whether the chat's agent is in a turn, as far as its journal says. */
  isWorking(sessionId: string): boolean {
    return this.states.get(sessionId)?.running ?? false
  }

  /** Whether its journal is open here and has no tool call yet. */
  isUntouched(sessionId: string): boolean {
    const journal = this.journal(sessionId)
    let called = journal === null
    journal?.visitItemsWithLinkage((_itemId, _sequence, body) => {
      called ||= body.kind === 'tool-call'
    })
    return !called
  }

  /** Judges the chat again, for news that no journal commit carries. */
  recheck(sessionId: string): void {
    const state = this.states.get(sessionId)
    if (state) {
      this.refresh(sessionId, state)
    }
  }

  /** Settles once the chat's row says what holds now. */
  async refreshed(sessionId: string): Promise<void> {
    this.recheck(sessionId)
    await this.states.get(sessionId)?.work
  }

  /** One journal commit, or a journal that was just opened. */
  observe(sessionId: string, journal: CheckPlanJournal): void {
    try {
      this.scan(sessionId, journal)
    } catch (error) {
      // The checklist is an extra: a commit's own delivery must never fail for it.
      this.warn('scanning a journal commit for checks failed', sessionId, error)
    }
  }

  private scan(sessionId: string, journal: CheckPlanJournal): void {
    const cursor = journal.cursor()
    const known = this.states.get(sessionId)
    if (
      !known ||
      known.journalRef.deref() !== journal ||
      known.epoch !== cursor.epoch ||
      cursor.sequence < known.sequence
    ) {
      this.adopt(sessionId, journal)
      return
    }
    const added: { itemId: string; body: AgentJournalItemBody }[] = []
    if (cursor.sequence > known.sequence) {
      const floor = known.sequence
      known.sequence = cursor.sequence
      journal.visitItemsWithLinkage((itemId, sequence, body, attribution) => {
        if (sequence > floor && isRootAgentJournalItem(attribution)) {
          added.push({ itemId, body })
          if (holdsBackgroundTask(body)) {
            known.tasks.add(itemId)
          }
        }
      })
    }
    this.settleTurn(sessionId, known, journal)
    this.settleCalls(sessionId, known, journal)
    for (const { itemId, body } of added) {
      this.observeNewItem(sessionId, known, itemId, body)
    }
    this.rereadNotices(sessionId, known, journal)
  }

  /** A journal seen for the first time: whatever its last checklist said is judged again. */
  private adopt(sessionId: string, journal: CheckPlanJournal): void {
    const cursor = journal.cursor()
    const { service } = this.deps
    const state: SessionState = {
      journalRef: new WeakRef(journal),
      epoch: cursor.epoch,
      sequence: cursor.sequence,
      turn: null,
      running: false,
      waiting: new Set(),
      calls: new Set(service.liveRuns(sessionId)),
      tasks: new Set(),
      row: null,
      left: [],
      review: null,
      notices: new Map(),
      ciPoll: undefined,
      ciPollUntil: 0,
      work: Promise.resolve(),
      lastRefresh: null
    }
    const turnIds = new Map<string, string>()
    journal.visitItemsWithLinkage((itemId, _sequence, body, attribution) => {
      if (!isRootAgentJournalItem(attribution)) {
        return
      }
      const turn = readAgentJournalTurn(body)
      if (turn) {
        turnIds.set(itemId, turn.turnId)
        state.turn = { turnId: turn.turnId, itemId }
        state.running = turn.state === 'running'
      } else if (holdsBackgroundTask(body)) {
        state.tasks.add(itemId)
      } else if (body.kind === 'status') {
        const review = this.reviewOf(body)
        if (review) {
          state.review = review
          state.notices.set(itemId, saidBy(body))
        }
        const scope = attribution.turnScope
        const turnId = scope?.kind === 'turn' ? turnIds.get(scope.turnItemId) : undefined
        const checklist =
          body.presentation === VERIFICATION_CHECKS_PRESENTATION
            ? readVerificationChecklist(body.checklist)
            : null
        if (checklist && scope?.kind === 'turn' && turnId) {
          const row = { turn: { turnId, itemId: scope.turnItemId }, checklist }
          if (!checklist.superseded) {
            state.row = row
          } else {
            state.left = withLeft(state.left, row)
          }
        }
      }
    })
    this.remember(sessionId, state)
    // Before the first turn, so nothing the agent does is missed. Just opening an old chat reads nothing.
    if (!state.turn || state.running) {
      this.begin(sessionId, state)
    }
    service.settleLostRuns(sessionId)
    this.settleCalls(sessionId, state, journal)
    if (state.row !== null || state.running) {
      this.catchUp(sessionId, state)
    }
  }

  /** The files or CI may have moved on since the checklist was last judged. */
  private catchUp(sessionId: string, state: SessionState): void {
    this.refresh(sessionId, state)
    if (state.review) {
      this.followCi(sessionId, state)
    }
  }

  private begin(sessionId: string, state: SessionState): void {
    this.enqueue(sessionId, state, () =>
      this.deps.service.begin(sessionId, () => this.isUntouched(sessionId))
    )
  }

  private remember(sessionId: string, state: SessionState): void {
    clearTimeout(this.states.get(sessionId)?.ciPoll)
    this.states.delete(sessionId)
    this.states.set(sessionId, state)
    for (const oldest of [...this.states.keys()].slice(
      0,
      Math.max(0, this.states.size - MAX_OBSERVED_SESSIONS)
    )) {
      this.states.delete(oldest)
    }
  }

  private settleCalls(sessionId: string, state: SessionState, journal: CheckPlanJournal): void {
    for (const itemId of state.calls) {
      const call = journal.itemBody(itemId)
      if (call?.kind === 'tool-call' && call.state === 'running') {
        continue
      }
      const ending =
        call?.kind === 'tool-call'
          ? runEnding(
              call,
              [...state.tasks].map((row) => journal.itemBody(row))
            )
          : UNSEEN_ENDING
      // Its row can still come while the turn that started it goes on.
      if (ending === 'running' || (ending === 'untracked' && state.running)) {
        continue
      }
      state.calls.delete(itemId)
      const ended = this.deps.service.runEnded(
        sessionId,
        itemId,
        ending === 'untracked' ? UNSEEN_ENDING : ending
      )
      this.track(ended.then((counted) => (counted ? this.refresh(sessionId, state) : undefined)))
    }
  }

  private settleTurn(sessionId: string, state: SessionState, journal: CheckPlanJournal): void {
    if (!state.running || !state.turn) {
      return
    }
    const turn = readAgentJournalTurn(journal.itemBody(state.turn.itemId) ?? undefined)
    if (turn?.state !== 'running') {
      state.running = false
      for (const told of state.waiting) {
        told()
      }
      state.waiting.clear()
      this.judgeEndedTurn(sessionId, state, state.turn)
    }
  }

  /** The next request may already wait, so the files are read at once and not when the work before
   *  this is done. Nothing that request does counts for the turn that ended. */
  private judgeEndedTurn(sessionId: string, state: SessionState, turn: ChecklistTurn): void {
    const laterCalls = (): Set<string> => {
      const journal = state.journalRef.deref()
      return journal ? callsAfterTurn(journal, turn.itemId) : new Set()
    }
    const judge = () => this.judge(sessionId, state, laterCalls)
    // Once the whole commit is scanned, which can hold the end of the turn's last run.
    const early = Promise.resolve()
      .then(judge)
      .catch(() => null)
    this.enqueue(sessionId, state, async () => {
      // The chat's start may not have been read yet.
      await this.show(sessionId, state, turn, (await early) ?? (await judge()))
    })
    if (state.review) {
      this.followCi(sessionId, state)
    }
  }

  private observeNewItem(
    sessionId: string,
    state: SessionState,
    itemId: string,
    body: AgentJournalItemBody
  ): void {
    const { service } = this.deps
    const turn = readAgentJournalTurn(body)
    if (turn) {
      state.turn = { turnId: turn.turnId, itemId }
      state.running = turn.state === 'running'
      this.begin(sessionId, state)
      if (!state.running) {
        this.judgeEndedTurn(sessionId, state, state.turn)
      } else if (state.row) {
        // Someone may have edited the files since the last turn, so its checklist is judged again.
        this.catchUp(sessionId, state)
      }
      return
    }
    if (body.kind === 'tool-call') {
      const command = shellCommandOf(body)
      if (command !== null) {
        const cwd = callFolder(body.input)
        service.runStarted(sessionId, {
          itemId,
          command,
          ...(cwd === undefined ? {} : { cwd }),
          mayHaveMoved: () => mayHaveMovedShell(state.journalRef.deref(), itemId)
        })
        state.calls.add(itemId)
        const journal = state.journalRef.deref()
        if (journal && body.state !== 'running') {
          this.settleCalls(sessionId, state, journal)
        }
      }
      return
    }
    if (body.kind === 'status') {
      this.readNotice(sessionId, state, itemId, body)
    }
  }

  private readNotice(
    sessionId: string,
    state: SessionState,
    itemId: string,
    body: Extract<AgentJournalItemBody, { kind: 'status' }>
  ): void {
    const review = this.reviewOf(body)
    const notice = review && readChatReviewNotice(body)
    if (review && notice) {
      state.review = review
      state.notices.set(itemId, saidBy(body))
      this.followCi(sessionId, state, notice.kind === 'checks' ? notice.head : null)
    }
  }

  /** A notice keeps its place in the journal when a rerun changes what it says. */
  private rereadNotices(sessionId: string, state: SessionState, journal: CheckPlanJournal): void {
    for (const [itemId, said] of state.notices) {
      const body = journal.itemBody(itemId)
      if (body?.kind === 'status' && saidBy(body) !== said) {
        this.readNotice(sessionId, state, itemId, body)
      }
    }
  }

  /** Reads the CI of `head` and of the workspace's commit, and keeps reading while that one runs. */
  private followCi(sessionId: string, state: SessionState, head: string | null = null): void {
    state.ciPollUntil = Date.now() + CI_POLL_WINDOW_MS
    this.enqueue(sessionId, state, () => this.readCi(sessionId, state, head))
  }

  private async readCi(sessionId: string, state: SessionState, head: string | null): Promise<void> {
    const { review } = state
    if (!review) {
      return
    }
    const { service, ciPollMs = CI_POLL_MS } = this.deps
    if (head) {
      await service.readCi(sessionId, review, head)
    }
    const { read, waiting } = await service.readOpenCi(sessionId, review, head)
    if (head || read) {
      this.refresh(sessionId, state)
    }
    await this.deps.afterCiRead?.(sessionId, review)
    clearTimeout(state.ciPoll)
    if (waiting && Date.now() < state.ciPollUntil) {
      // The refresh above comes first, or slow ones would pile up behind the polls.
      void state.work.then(() => this.pollCiLater(sessionId, state, ciPollMs))
    }
  }

  private pollCiLater(sessionId: string, state: SessionState, delayMs: number): void {
    const isCurrent = (): boolean => this.states.get(sessionId) === state
    if (!isCurrent()) {
      return
    }
    clearTimeout(state.ciPoll)
    state.ciPoll = setTimeout(() => {
      if (isCurrent() && state.journalRef.deref()) {
        this.enqueue(sessionId, state, () => this.readCi(sessionId, state, null))
      }
    }, delayMs)
    state.ciPoll.unref()
  }

  private reviewOf(row: { presentation?: string; text: string }): ChatReviewLink | null {
    return readChatReviewNotice(row)?.review ?? null
  }

  /** Judges the chat again and shows the answer, once for any number of asks before it starts. */
  private refresh(sessionId: string, state: SessionState): void {
    if (state.lastRefresh) {
      return
    }
    const own = Symbol('refresh')
    const { turn, running } = state
    const isOver = (): boolean => state.turn !== turn || state.running !== running
    this.enqueue(sessionId, state, async () => {
      if (state.lastRefresh === own) {
        state.lastRefresh = null
      }
      const judged = isOver() ? null : await this.judge(sessionId, state)
      if (!isOver()) {
        await this.show(sessionId, state, turn, judged)
        if (state.review) {
          await this.deps.afterCiRead?.(sessionId, state.review)
        }
      } else if (!state.row) {
        // The end of a turn is judged by itself, and so is a new one where a row can change.
        this.refresh(sessionId, state)
      }
    })
    state.lastRefresh = own
  }

  /** A row that says something is brought up to date even when there is nothing left to say. */
  private judge(sessionId: string, state: SessionState, laterCalls?: () => ReadonlySet<string>) {
    const isShown = (state.row?.checklist.items.length ?? 0) > 0
    return this.deps.service.judge(sessionId, laterCalls, isShown)
  }

  private async show(
    sessionId: string,
    state: SessionState,
    turn: ChecklistTurn | null,
    judged: { checklist: VerificationChecklist } | null
  ): Promise<void> {
    if (!turn || !judged) {
      return
    }
    const { checklist } = judged
    const moment = { turnItemId: turn.itemId, shownClaims: shownClaims(state) }
    const shown = (await this.deps.withOutcome?.(sessionId, checklist, moment)) ?? checklist
    await this.updateLeft(sessionId, state)
    await this.publish(sessionId, state, turn, shown)
  }

  private async updateLeft(sessionId: string, state: SessionState): Promise<void> {
    for (const [at, { turn, checklist: known }] of state.left.entries()) {
      const checklist = this.deps.replaced?.(sessionId, known) ?? known
      if (
        checklist.claim?.later.at(-1)?.at !== known.claim?.later.at(-1)?.at &&
        (await this.append(sessionId, state, turn, checklist))
      ) {
        state.left[at] = { turn, checklist }
      }
    }
  }

  private async publish(
    sessionId: string,
    state: SessionState,
    turn: ChecklistTurn,
    checklist: VerificationChecklist
  ): Promise<void> {
    const { row } = state
    if (row && addsNothing(row.checklist, checklist)) {
      return
    }
    if (!row && checklist.items.length === 0) {
      return
    }
    if (row && row.turn.itemId !== turn.itemId) {
      const replaced = this.deps.replaced?.(sessionId, row.checklist)
      const left = { turn: row.turn, checklist: replaced ?? { ...row.checklist, superseded: true } }
      await this.append(sessionId, state, left.turn, left.checklist)
      state.left = withLeft(state.left, left)
    }
    if (await this.append(sessionId, state, turn, checklist)) {
      state.row = { turn, checklist }
    }
  }

  private async append(
    sessionId: string,
    state: SessionState,
    turn: ChecklistTurn,
    checklist: VerificationChecklist
  ): Promise<boolean> {
    // A rewind or restore replaced the rows this was derived from.
    const journal = state.journalRef.deref()
    if (!journal || this.deps.canWrite?.() === false || journal.cursor().epoch !== state.epoch) {
      return false
    }
    await appendChecklistRow(journal, turn, checklist, this.deps.fence(sessionId))
    return true
  }

  /** Work for one chat runs in order, so an older judgement can't land over a newer one. */
  private enqueue(sessionId: string, state: SessionState, work: () => Promise<void>): void {
    state.lastRefresh = null
    const done = state.work.then(work).catch((error: unknown) => {
      this.warn('bringing a chat’s checks up to date failed', sessionId, error)
    })
    state.work = done
    this.track(done)
  }

  private track(work: Promise<void>): void {
    this.pending.add(work)
    void work.finally(() => this.pending.delete(work))
  }

  private warn(message: string, sessionId: string, error: unknown): void {
    this.deps.logger.warn(message, { scope: 'check-plan', sessionId, error })
  }
}
