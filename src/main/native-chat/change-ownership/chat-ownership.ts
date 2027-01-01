// The owners of one chat's changes. The plugin says who they are and what they decided; this reads
// what really changed, has them asked when a decision is missing, and says what still holds the work.
//
// WHY IT NEVER TRUSTS THE AGENT'S OWN REPORT: a shell command, a background program or another chat
// can change any file, so the files are read again before anything counts as decided.

import { isAbsolute, join } from 'node:path'
import type {
  OwnershipAnswer,
  OwnershipAvailability,
  OwnershipNews,
  OwnershipPlan
} from '../../../shared/harness-bridge/ownership-contract'
import type { VerificationItem } from '../../../shared/verification-checklist'
import type { HarnessChat } from '../../pi/harness-bridge/harness-chat'
import { pathInWorkspace } from '../../pi/harness-bridge/chat-language-tools'
import type { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import { ChatStart } from './chat-start'
import { ExclusiveDomains, type Specialists } from './exclusive-domains'
import { decisionItems } from './held-decisions'
import { OwnerNews } from './owner-news'
import { OwnershipAccess } from './ownership-access'
import { OwnershipQuestions } from './ownership-questions'
import {
  readReview,
  readTargets,
  standingOf,
  type OwnedDomain,
  type OwnershipReview
} from './ownership-review'
import type { OwnershipSource } from './ownership-source'
import { OwnershipState, type PlannedChange } from './ownership-state'
import { domainText, failedText, noteText, reviewText, type ShownDomain } from './ownership-words'

/** A checklist waits this long for the owners of new files, and says so when that isn't enough. */
const CHECK_WAIT_MS = 2500
const STATUS_WAIT_MS = 1000
const STATUS_KEPT_MS = 3000
const WATCH_MS = 45_000
const WATCH_IDLE_MS = 300_000
const BUSY_MS = 30 * 60_000
const WATCH_LIMIT_MS = 86_400_000
const TARGETS_KEPT = 500
/** Edits come in groups, and each question can start a paid session. */
const EDITS_SETTLE_MS = 20_000
const UNTITLED = 'Work in this chat'

export type ChatOwnershipDeps = {
  /** Null while a person has the module off. */
  source: () => OwnershipSource | null
  chat: HarnessChat
  /** The workspace as the plugin knows it. */
  workspaceId: string
  /** The folder the chat's agent runs in. */
  folder: () => Promise<string | null>
  /** The folder of the whole workspace, which the plugin names files from. */
  workspaceFolder: () => Promise<string | null>
  /** Names the exact files of the workspace now; null when they can't be read. */
  files: () => Promise<string | null>
  isWorking: () => boolean
  /** Whether the agent has used no tool in this chat yet, as far as anybody can tell. */
  isUntouched: () => boolean
  /** Has the chat's checklist judged again. */
  recheck: () => void
  delegation: () => Specialists | null
  records: Pick<HarnessBridgeRecords, 'remember' | 'eventPayloads'>
  logger: StructuredAgentSessionLogger
  now?: () => number
}

type WritesNote = (text: string | null) => void

async function within(work: Promise<unknown>, limitMs: number): Promise<void> {
  const { promise: over, resolve } = Promise.withResolvers<void>()
  const limit = setTimeout(resolve, limitMs)
  await Promise.race([work, over]).finally(() => clearTimeout(limit))
}

const refused = (text: string): OwnershipAnswer => ({ status: 'refused', text })

export class ChatOwnership {
  private readonly access: OwnershipAccess
  private readonly state: OwnershipState
  private readonly questions: OwnershipQuestions
  private readonly exclusives: ExclusiveDomains
  private readonly start: ChatStart
  private readonly news = new OwnerNews()
  private review: OwnershipReview | null = null
  private statusAt = 0
  /** What the plugin said of files the agent was about to edit, by domain. */
  private readonly targets = new Map<string, OwnedDomain>()
  private readonly seenTargets = new Set<string>()
  /** The files the last check was about, and why it failed if it did. */
  private last: { files: string | null; at: number; failure: string | null } | null = null
  private checking: { files: string | null; done: Promise<void> } | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private write: WritesNote | null = null
  private written = ''
  private watch: NodeJS.Timeout | undefined
  private asking: NodeJS.Timeout | undefined
  private activeAt: number

  constructor(private readonly deps: ChatOwnershipDeps) {
    this.access = new OwnershipAccess(deps)
    this.state = new OwnershipState(deps.chat.session, deps.records)
    this.questions = new OwnershipQuestions(this.state, () => this.now())
    this.exclusives = new ExclusiveDomains(this.state, {
      folder: deps.folder,
      delegation: deps.delegation,
      warn: (message, error) => this.warn(message, error)
    })
    this.start = new ChatStart(this.state, {
      files: deps.files,
      isUntouched: deps.isUntouched,
      warn: (message, error) => this.warn(message, error)
    })
    this.activeAt = this.now()
  }

  async available(): Promise<OwnershipAvailability> {
    const standing = await this.deps.source()?.standing(this.deps.chat)
    if (!standing || (await this.deps.folder()) === null) {
      return { status: 'unavailable', reason: 'no-workspace' }
    }
    // Also without the plugin: a person may grant it once the agent has changed something.
    const noted = this.start.note()
    if (standing.status === 'unavailable') {
      return standing
    }
    await noted
    return { status: 'ready' }
  }

  /** Writes what changed about the owners into the chat; null once its program is gone. */
  writesWith(write: WritesNote | null): void {
    this.write = write
  }

  stop(): void {
    clearTimeout(this.watch)
    clearTimeout(this.asking)
    this.write = null
  }

  /** What holds the work, or no longer does, for the files as they are now. */
  async held(): Promise<VerificationItem[]> {
    await this.start.note()
    const ready = await this.access.granted().catch((error: unknown) => {
      this.warn('finding the Ownership plugin failed', error)
      return 'unknown' as const
    })
    if (ready === null) {
      // A person took the plugin or its grant away, which takes its rules away too.
      this.last = null
      this.review = null
      return []
    }
    const files = await this.deps.files()
    this.noteRun()
    if (!this.hasWork(files)) {
      this.watchOn()
      return []
    }
    if (ready === 'unknown') {
      return this.watched(this.items(false))
    }
    if (this.isRead(files)) {
      await within(this.readStatus(), STATUS_WAIT_MS)
    }
    // The files of a running agent still move, and its edits are looked up as it makes them.
    const isWorking = this.deps.isWorking()
    if (!isWorking && !this.isRead(files)) {
      await within(this.check(files), CHECK_WAIT_MS)
    }
    if (!isWorking && this.isRead(files)) {
      void this.enqueue(() => this.askMissing()).catch(() => undefined)
    }
    return this.watched(this.items(this.isRead(files)))
  }

  private watched(items: VerificationItem[]): VerificationItem[] {
    this.watchOn(items.length > 0)
    return items
  }

  async plan({ title, changes }: OwnershipPlan): Promise<OwnershipAnswer> {
    const planned = await Promise.all(
      changes.map(async ({ paths, behavior, newMechanism }, at): Promise<PlannedChange> => {
        const inside = await Promise.all(paths.map((path) => this.inside(path)))
        return {
          id: `plan-${at + 1}`,
          behavior,
          paths: [...new Set(inside.flatMap((path) => path ?? []))],
          contracts: [],
          newMechanism: newMechanism === null ? null : { rationale: newMechanism }
        }
      })
    )
    return this.answered(async () => (await this.replan(title, planned)) ?? this.askMissing())
  }

  async status(): Promise<OwnershipAnswer> {
    await this.start.note()
    const files = await this.deps.files()
    if (!(await this.access.granted())) {
      return refused(await this.access.missing())
    }
    // Comparing files that this chat left alone would take its plan for a change of nothing.
    const isPlanOnly = !this.hasWork(files) && this.state.now.changeId !== null
    await (isPlanOnly || this.isRead(files) ? this.readStatus(true) : this.check(files))
    const failure = this.last?.failure
    return failure ? refused(failedText(failure)) : this.answered(async () => null)
  }

  async ask(id: string, context: string | null): Promise<OwnershipAnswer> {
    const domain = this.review?.domains.find((each) => each.domain === id)
    if (!domain) {
      return refused(this.unknownDomain(id))
    }
    if (standingOf(domain) === 'covered') {
      return refused(`Nothing to ask. ${domainText(this.shown(domain))}`)
    }
    return this.questions.left() === 0
      ? refused(
          'This chat has sent all the questions it may send in a day. Ask the person here instead.'
        )
      : this.answered(() => this.consult([domain], context))
  }

  /** From now on only accepted edits of specialists count in the domain's files. */
  async exclusive(id: string): Promise<OwnershipAnswer> {
    const domain = this.known().find((each) => each.domain === id)
    if (!domain) {
      return refused(this.unknownDomain(id))
    }
    const { label, roots } = domain
    const refusal = await this.enqueue(async () => {
      const reason = this.exclusives.has(id)
        ? null
        : await this.exclusives.claim(domain, this.review?.changeId ?? null)
      if (reason === null) {
        this.last = null
      }
      return reason
    })
    if (refusal !== null) {
      return refused(
        `Quirky can’t keep other edits out of ${label} here: ${refusal} Nothing changed.`
      )
    }
    this.deps.recheck()
    return {
      status: 'ok',
      text: `From now on, files of ${label} (${roots.join(', ')}) count only when they hold what an edit specialist of yours left there. Give the delegate tool an edit task for them, then put its patch in place as it is. Any other change to them, by you, a shell command or another program, holds this work until it is undone. You can’t turn this off again. A person can, with an exception or by closing the change in Ownership.`
    }
  }

  /** The agent is about to edit `path`. */
  async target(path: string, told: string | null): Promise<OwnershipNews> {
    this.heard(told)
    const inside = await this.inside(path)
    if (inside && !this.seenTargets.has(inside)) {
      const answer = await this.access.call('ownership_targets', { paths: [inside] })
      const found = answer.status === 'ok' ? readTargets(answer.value) : null
      if (found) {
        this.state.set({ enforces: found.enforces })
      }
      if (found && this.seenTargets.size < TARGETS_KEPT) {
        this.seenTargets.add(inside)
      }
      const unplanned = (found?.domains ?? []).filter(
        ({ domain }) => !this.review?.domains.some((each) => each.domain === domain)
      )
      for (const domain of unplanned) {
        this.targets.set(domain.domain, domain)
      }
      // One of another chat keeps its own plan.
      const open = found?.change
      if (unplanned.length > 0 && (!open || open.changeId === this.state.now.changeId)) {
        void this.addToPlan(inside).catch(() => undefined)
      }
    }
    return this.unread()
  }

  async unreadNews(told: string | null): Promise<OwnershipNews> {
    this.heard(told)
    this.noteRun()
    await within(this.readStatus(), STATUS_WAIT_MS)
    return this.unread()
  }

  private heard(told: string | null): void {
    this.activeAt = this.now()
    this.news.arrived(told)
  }

  private unread(): OwnershipNews {
    this.writeDown()
    return this.news.unread(this.shownAll())
  }

  private async answered(work: () => Promise<string | null>): Promise<OwnershipAnswer> {
    this.activeAt = this.now()
    const failure = await this.enqueue(work)
    if (failure !== null) {
      return refused(failure)
    }
    const shown = this.shownAll()
    this.writeDown()
    this.news.tellAll(shown)
    return { status: 'ok', text: reviewText(shown, this.review, this.questions.left()) }
  }

  /** Puts a file the agent edits into the plan. Its owner hears of it once the edits pause, or of the
   *  real files if the agent stops first. */
  private addToPlan(path: string): Promise<string | null> {
    return this.enqueue(async () => {
      // Owners who were asked about the real files are asked again when the agent stops.
      if (this.review?.phase === 'diff' && this.review.domains.length > 0) {
        return null
      }
      const { title, planned } = this.state.now
      const id = `edit-${planned.length + 1}`
      const added = { id, behavior: null, paths: [path], contracts: [], newMechanism: null }
      const failure = await this.replan(title ?? UNTITLED, [...planned, added])
      clearTimeout(this.asking)
      if (failure === null) {
        this.asking = setTimeout(() => void this.askAboutPlan(), EDITS_SETTLE_MS)
        this.asking.unref()
      }
      return failure
    })
  }

  private async askAboutPlan(): Promise<void> {
    await this.enqueue(async () =>
      this.review?.phase === 'plan' && this.deps.isWorking() ? this.askMissing() : null
    ).catch(() => undefined)
  }

  private async replan(title: string, planned: PlannedChange[]): Promise<string | null> {
    const answer = await this.access.call('ownership_plan', {
      title,
      changes: planned,
      consult: false
    })
    if (answer.status === 'failed') {
      return answer.text
    }
    this.state.set({ title, planned })
    // The files haven't been compared with this plan yet.
    this.last = null
    return this.adopt(answer.value) ? null : failedText('invalid_answer')
  }

  /** One check of the files as they are; everybody who asks about the same files waits for it. */
  private check(files: string | null): Promise<void> {
    if (this.checking?.files === files) {
      return this.checking.done
    }
    const done = this.enqueue(async () => {
      const at = this.now()
      await this.exclusives.compare()
      const answer = await this.access.call('ownership_check', { consult: false })
      const failure =
        answer.status === 'failed'
          ? answer.code
          : this.adopt(answer.value)
            ? null
            : 'invalid_answer'
      if (failure === null && this.review) {
        await this.exclusives.carryOver(this.review.changeId, (ended) => this.closedByPerson(ended))
      }
      const isSame = (await this.deps.files()) === files
      // Null matches no files that can be named, so those that moved on are read again.
      this.last = { files: isSame ? files : null, at, failure }
      this.writeDown()
      if (isSame || !this.deps.isWorking()) {
        this.deps.recheck()
      }
    })
      .catch(() => {
        this.last = { files, at: this.now(), failure: 'plugin_failed' }
      })
      .finally(() => {
        this.checking = null
      })
    this.checking = { files, done }
    return done
  }

  private async closedByPerson(changeId: string): Promise<boolean | null> {
    const answer = await this.access.call('ownership_status', { changeId })
    const ended = answer.status === 'ok' ? readReview(answer.value) : null
    return ended?.status === 'closed' ? ended.closedByPerson === true : null
  }

  /** Whether the chat may have changed anything. One that only reads or plans holds nothing. */
  private hasWork(files: string | null): boolean {
    return this.start.isPast(files) || this.state.now.exclusive.length > 0
  }

  private isRead(files: string | null): boolean {
    const { last } = this
    // Files without a name may have moved on, and a plugin that failed may work again.
    const lasts = files !== null && last?.failure === null
    return last !== null && last.files === files && (lasts || this.now() - last.at < WATCH_MS)
  }

  /** The answers that came in since, or what was known before a restart. It needs no file. */
  private async readStatus(isDue = this.now() - this.statusAt >= STATUS_KEPT_MS): Promise<void> {
    const { review } = this
    const { changeId } = this.state.now
    if (!isDue || changeId === null || review?.domains.length === 0) {
      return
    }
    this.statusAt = this.now()
    const answer = await this.access.call('ownership_status', { changeId })
    const latest = answer.status === 'ok' ? readReview(answer.value) : null
    if (!latest || this.review !== review) {
      return
    }
    if (latest.status === 'closed') {
      this.review = null
      this.last = null
      this.state.set({ changeId: null })
      return
    }
    this.adopt(latest)
    this.writeDown()
  }

  /** Takes over what the plugin says; false when it can't be read. */
  private adopt(value: unknown): boolean {
    const review = readReview(value)
    if (!review) {
      return false
    }
    this.review = review
    for (const { domain } of review.domains) {
      this.targets.delete(domain)
    }
    this.state.set({
      changeId: review.changeId,
      required: review.domains
        .filter(({ enforced }) => enforced)
        .map(({ domain, label }) => ({ domain, label })),
      enforces: review.enforces
    })
    this.exclusives.follow(review)
    this.questions.follow(review)
    return true
  }

  private async askMissing(): Promise<string | null> {
    const due = this.review ? this.questions.due(this.review) : []
    const failure = due.length > 0 ? await this.consult(due, null) : null
    if (failure !== null) {
      this.warn(failure)
    } else if (due.length > 0) {
      this.deps.recheck()
    }
    return failure
  }

  private async consult(domains: OwnedDomain[], context: string | null): Promise<string | null> {
    const { review } = this
    if (!review) {
      return null
    }
    const answer = await this.access.call('ownership_consult', {
      changeId: review.changeId,
      domains: domains.map(({ domain }) => domain),
      ...(context ? { context } : {})
    })
    if (answer.status === 'failed') {
      return answer.text
    }
    this.questions.asked(domains)
    await this.readStatus(true)
    return null
  }

  private items(isRead: boolean): VerificationItem[] {
    const failure = isRead ? (this.last?.failure ?? null) : null
    const isWorking = this.deps.isWorking()
    return [
      ...decisionItems(this.state.now, this.review, { isRead, failure, isWorking }),
      ...this.exclusives.items(isRead)
    ]
  }

  private known(): OwnedDomain[] {
    return [...(this.review?.domains ?? []), ...this.targets.values()]
  }

  private shown(domain: OwnedDomain): ShownDomain {
    return {
      domain,
      mode: this.exclusives.has(domain.domain)
        ? 'exclusive'
        : domain.enforced
          ? 'review-required'
          : 'advice',
      others: new Map(
        this.review?.overlaps.map(({ changeId, title }) => [changeId, `“${title}”`] as const)
      )
    }
  }

  private shownAll(): ShownDomain[] {
    return this.known().map((domain) => this.shown(domain))
  }

  private unknownDomain(id: string): string {
    const known = this.known().map(({ domain }) => domain)
    return known.length > 0
      ? `This change doesn’t touch an area called ${id}. It touches: ${known.join(', ')}.`
      : 'Quirky knows of no owned area that this change touches. Plan it first, or edit a file.'
  }

  private writeDown(): void {
    const text = noteText(this.shownAll())
    if (this.write && text !== '' && text !== this.written) {
      this.written = text
      this.write(text)
    }
  }

  private noteRun(): void {
    if (this.questions.noteRun(this.deps.isWorking())) {
      this.activeAt = this.now()
    }
  }

  /** Looks again by itself for a while: a program can go on writing after the agent has stopped, and
   *  an owner takes its time. */
  private watchOn(isHolding = false): void {
    clearTimeout(this.watch)
    const idle = this.now() - this.activeAt
    const isAffected = isHolding || this.known().length > 0 || this.state.now.required.length > 0
    if (idle < (isAffected ? WATCH_LIMIT_MS : BUSY_MS)) {
      this.watch = setTimeout(this.deps.recheck, idle < BUSY_MS ? WATCH_MS : WATCH_IDLE_MS)
      this.watch.unref()
    }
  }

  private async inside(path: string): Promise<string | null> {
    const [folder, root] = await Promise.all([this.deps.folder(), this.deps.workspaceFolder()])
    return folder === null || root === null
      ? null
      : pathInWorkspace(root, isAbsolute(path) ? path : join(folder, path))
  }

  /** One thing at a time, so a plan and a check can't answer over each other. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const done = this.queue.then(work)
    this.queue = done.catch((error: unknown) => this.warn('asking about owners failed', error))
    return done
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private warn(message: string, error?: unknown): void {
    this.deps.logger.warn(message, {
      scope: 'change-ownership',
      sessionId: this.deps.chat.session,
      ...(error === undefined ? {} : { error })
    })
  }
}
