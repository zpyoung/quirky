// Keeps a chat's checklist row true. It reads journal commits for what may change it (a turn, a
// check's run, a CI verdict) and writes one row, moved to the turn that changed what it says.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity,
  type AgentJournalToolCallItem,
  type AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { isRecord } from '../../../shared/agent-status-child-work-value-guards'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import { readChatReviewNotice } from '../../../shared/native-chat-review'
import {
  readVerificationChecklist,
  VERIFICATION_CHECKS_PRESENTATION,
  verificationChecklistBody,
  type VerificationChecklist
} from '../../../shared/verification-checklist'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import { shellCommandOf } from '../agent-session-timeline/test-result-derivation'
import { holdsBackgroundTask, runEnding } from './background-run-ending'
import type { CheckPlanJournal } from './check-corrections'
import type { CheckPlanService } from './check-plan-service'
import { addsNothing } from './checklist-revision'
import type { GitHubReview } from './ci-check-evidence'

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
    checklist: VerificationChecklist
  ) => VerificationChecklist | Promise<VerificationChecklist>
  /** A row that a later turn replaces, as it is left. */
  replaced?: (sessionId: string, checklist: VerificationChecklist) => VerificationChecklist
  /** Tests drive this; production takes the default. */
  ciPollMs?: number
}

type Turn = { turnId: string; itemId: string }
type PublishedRow = { turn: Turn; checklist: VerificationChecklist }

// weak so an idle-released journal is not kept alive by the observer
type SessionState = {
  journalRef: WeakRef<CheckPlanJournal>
  epoch: string
  sequence: number
  turn: Turn | null
  running: boolean
  /** Told when the turn ends. */
  waiting: Set<() => void>
  /** Shell calls whose command hasn't been seen to end. */
  calls: Set<string>
  /** The rows of what the agent left running in the background. */
  tasks: Set<string>
  row: PublishedRow | null
  /** The replaced row whose claim still gathers what becomes of its checks. */
  left: PublishedRow | null
  review: GitHubReview | null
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
const MOVES_SHELL = /(?:^|[;&|(\n])\s*(?:cd|pushd|popd)\b/

function identityOf(turnId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `verification-checks:${turnId}` }
}

function saidBy({ presentation, text }: Extract<AgentJournalItemBody, { kind: 'status' }>): string {
  return `${presentation}\n${text}`
}

function callFolder(input: unknown): string | undefined {
  const folder = isRecord(input) ? (input.cwd ?? input.workdir) : undefined
  return typeof folder === 'string' ? folder : undefined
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
      left: null,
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
          } else if (checklist.claim) {
            state.left = row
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
    const untouched = (): boolean => {
      const journal = state.journalRef.deref()
      let called = journal === undefined
      journal?.visitItemsWithLinkage((_itemId, _sequence, body) => {
        called ||= body.kind === 'tool-call'
      })
      return !called
    }
    this.enqueue(sessionId, state, () => this.deps.service.begin(sessionId, untouched))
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
      this.catchUp(sessionId, state)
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
      // Someone may have edited the files since the last turn, so its checklist is judged again.
      if (state.row || !state.running) {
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
          mayHaveMoved: () => this.shellMoved(state, itemId)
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

  private reviewOf(row: { presentation?: string; text: string }): GitHubReview | null {
    const review = readChatReviewNotice(row)?.review
    return review?.provider === 'github' ? review : null
  }

  /** Some agents keep one shell, so an earlier `cd` decides where a bare command runs. */
  private shellMoved(state: SessionState, runItemId: string): boolean {
    let moved = false
    state.journalRef.deref()?.visitItemsWithLinkage((itemId, _sequence, body) => {
      const command =
        body.kind === 'tool-call' && itemId !== runItemId ? shellCommandOf(body) : null
      moved ||= command !== null && MOVES_SHELL.test(command)
    })
    return moved
  }

  /** Judges the chat again and shows the answer, once for any number of asks before it starts. */
  private refresh(sessionId: string, state: SessionState): void {
    if (state.lastRefresh) {
      return
    }
    const own = Symbol('refresh')
    this.enqueue(sessionId, state, async () => {
      if (state.lastRefresh === own) {
        state.lastRefresh = null
      }
      const judged = await this.deps.service.judge(sessionId)
      if (judged) {
        const { checklist } = judged
        const shown = (await this.deps.withOutcome?.(sessionId, checklist)) ?? checklist
        await this.updateLeft(sessionId, state)
        await this.publish(sessionId, state, shown)
      }
    })
    state.lastRefresh = own
  }

  private async updateLeft(sessionId: string, state: SessionState): Promise<void> {
    const { left } = state
    if (!left) {
      return
    }
    const checklist = this.deps.replaced?.(sessionId, left.checklist) ?? left.checklist
    if (
      checklist.claim?.later.at(-1)?.at !== left.checklist.claim?.later.at(-1)?.at &&
      (await this.append(sessionId, state, left.turn, checklist))
    ) {
      state.left = { turn: left.turn, checklist }
    }
  }

  private async publish(
    sessionId: string,
    state: SessionState,
    checklist: VerificationChecklist
  ): Promise<void> {
    const { row, turn } = state
    if (!turn || (row && addsNothing(row.checklist, checklist))) {
      return
    }
    if (!row && checklist.items.length === 0) {
      return
    }
    if (row && row.turn.itemId !== turn.itemId) {
      const replaced = this.deps.replaced?.(sessionId, row.checklist)
      const left = { turn: row.turn, checklist: replaced ?? { ...row.checklist, superseded: true } }
      await this.append(sessionId, state, left.turn, left.checklist)
      state.left = left.checklist.claim ? left : state.left
    }
    if (await this.append(sessionId, state, turn, checklist)) {
      state.row = { turn, checklist }
    }
  }

  private async append(
    sessionId: string,
    state: SessionState,
    turn: Turn,
    checklist: VerificationChecklist
  ): Promise<boolean> {
    // A rewind or restore replaced the rows this was derived from.
    const journal = state.journalRef.deref()
    if (!journal || this.deps.canWrite?.() === false || journal.cursor().epoch !== state.epoch) {
      return false
    }
    const turnScope: AgentJournalTurnScope =
      journal.itemBody(turn.itemId) === null
        ? AGENT_JOURNAL_THREAD_SCOPE
        : { kind: 'turn', turnItemId: turn.itemId }
    await journal.appendItem(identityOf(turn.turnId), verificationChecklistBody(checklist), {
      fence: this.deps.fence(sessionId),
      turnScope
    })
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
