// A chat's check plan: what its changes need, and what the runs Quirky saw say about it.
//
// WHY IT NEVER STARTS A CHECK: a run costs the owner's machine and can change files, so only the
// agent's own approved tool calls and CI run one. This reads what they did and decides what it means.

import type { CheckExpectation, CheckResult } from '../../../packages/plugin-sdk/check-results'
import { isSameCheckInput } from '../../../packages/plugin-sdk/check-results'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session-journal-types'
import type { ChatReviewLink } from '../../../shared/native-chat-review'
import type { VerificationItem } from '../../../shared/verification-checklist'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import { coveredFiles, planChecks, type CheckPlan } from './check-plan'
import {
  approvedRequirementsSchema,
  CHECK_SUGGESTION_LIMIT,
  checkSuggestionSchema,
  type ApprovedRequirements,
  type CheckSuggestion,
  type RequirementCoverage
} from './check-plan-inputs'
import type { CheckPlanRecords, StoredCheck } from './check-plan-records'
import {
  digestOf,
  policyInForce,
  readCheckPolicy,
  type CheckPolicy,
  type PolicyCheck
} from './check-policy'
import {
  checkExpectation,
  judgeChecks,
  lastAttempt,
  type CheckBindings,
  type JudgedChecks
} from './check-verdicts'
import { ciOutcome, type ReadCiChecks } from './ci-check-evidence'
import { permittedRun } from './command-words'
import { evidenceId } from './evidence-id'
import { endOf } from './finished-check-run'
import { readPolicyText } from './policy-in-force'
import {
  changedSince,
  commitCheckInput,
  MOVED_ON,
  readWorkspaceCheckInput,
  workspaceCommit,
  type WorkspaceCheckInput
} from './workspace-check-input'

export type CheckPlanServiceDeps = {
  records: CheckPlanRecords
  /** Where the chat's agent runs; null when this host has no directory for it. */
  directory: (sessionId: string) => Promise<string | null>
  member: (sessionId: string) => CheckExpectation['member'] | null
  readCi: ReadCiChecks
  /** What a person approved for this chat; null while the source can't answer. Absent: no source. */
  requirements?: (sessionId: string) => Promise<ApprovedRequirements | null>
  /** Decisions of others that the files need, whether or not the repository lists checks. */
  decisions?: (sessionId: string) => Promise<VerificationItem[]>
  logger: StructuredAgentSessionLogger
  now?: () => number
}

type ShellRun = {
  itemId: string
  command: string
  cwd?: string
  /** Whether an earlier command may have left the shell in another folder. */
  mayHaveMoved: () => boolean
}

/** What a reader needs to judge one check itself, with the shared contract. */
export type CheckEvidence = { expected: CheckExpectation; results: CheckResult[] }

type Situation = {
  directory: string
  policy: CheckPolicy | null
  plan: CheckPlan
  bindings: CheckBindings
  workspace: WorkspaceCheckInput
  requirements: RequirementCoverage
  requirementsSince: number | null
  impactKnown: boolean
}

type LiveRun = {
  ended: boolean
  /** The checks it is a run of, each with the result it ends as. */
  started: Promise<{ directory: string; before: WorkspaceCheckInput; checks: LiveCheck[] } | null>
}
type LiveCheck = {
  recordId: string
  check: PolicyCheck
  files: string[]
  result: CheckResult
  blocked: string | null
}

export class CheckPlanService {
  private readonly live = new Map<string, LiveRun>()
  private readonly settling = new Map<string, Set<Promise<unknown>>>()
  private readonly beginning = new Map<string, Promise<void>>()
  private readonly lastRead = new Map<string, WorkspaceCheckInput['input']>()

  constructor(private readonly deps: CheckPlanServiceDeps) {}

  /** Remembers where the chat started, once: its list of checks and its files. `untouched` says,
   *  once they are read, that the agent can't have changed them yet. */
  begin(sessionId: string, untouched: () => boolean = () => false): Promise<void> {
    if (this.deps.records.plan(sessionId)) {
      return Promise.resolve()
    }
    const known = this.beginning.get(sessionId)
    if (known) {
      return known
    }
    const begun = this.readStart(sessionId, untouched).finally(() =>
      this.beginning.delete(sessionId)
    )
    this.beginning.set(sessionId, begun)
    return begun
  }

  private async readStart(sessionId: string, untouched: () => boolean): Promise<void> {
    const directory = await this.deps.directory(sessionId)
    if (directory === null) {
      return
    }
    const policyText = await readPolicyText(directory)
    const read =
      policyText !== null && readCheckPolicy(policyText)
        ? await readWorkspaceCheckInput(directory)
        : null
    // Files read after the agent began would hide what it had already changed.
    const workspace: WorkspaceCheckInput =
      read && untouched() ? read : { input: { kind: 'unavailable', reason: 'start_not_captured' } }
    this.deps.records.savePlan(sessionId, {
      baseline: { policyText, workspace },
      requirements: null,
      requirementsSince: null,
      suggestions: []
    })
  }

  /** A shell command the agent started. Anything that isn't a permitted check is ignored. */
  runStarted(sessionId: string, run: ShellRun): void {
    const key = `${sessionId}\0${run.itemId}`
    if (this.live.has(key)) {
      return
    }
    const live: LiveRun = {
      ended: false,
      started: Promise.resolve(null)
    }
    live.started = this.startRun(sessionId, run, live).catch((error: unknown) => {
      this.warn('reading a check run failed', sessionId, error)
      return null
    })
    this.live.set(key, live)
    this.settle(sessionId, live.started)
  }

  /** The command ended. Resolves to whether it was a run of a permitted check. */
  runEnded(sessionId: string, itemId: string, call: AgentJournalToolCallItem): Promise<boolean> {
    const key = `${sessionId}\0${itemId}`
    const live = this.live.get(key)
    if (!live || live.ended) {
      return Promise.resolve(false)
    }
    // Set before anything is awaited: contents read after the end don't show what the run read.
    live.ended = true
    const ended = this.endRun(sessionId, live, itemId, call)
      .catch((error: unknown) => {
        this.warn('recording a check run failed', sessionId, error)
        return false
      })
      .finally(() => this.live.delete(key))
    this.settle(sessionId, ended)
    return ended
  }

  /** Runs this process never saw the end of can't have a result any more. */
  settleLostRuns(sessionId: string): void {
    for (const { id, ...record } of this.deps.records.results(sessionId)) {
      const [itemId] = id.split('#')
      if (
        record.result.status === 'pending' &&
        !id.startsWith('ci:') &&
        !this.live.has(`${sessionId}\0${itemId}`)
      ) {
        this.deps.records.saveResult(sessionId, id, {
          ...record,
          result: { ...record.result, status: 'canceled', reason: 'host_restarted' }
        })
      }
    }
  }

  /** The runs still going, for a journal that was reopened while they went. */
  liveRuns(sessionId: string): string[] {
    const prefix = `${sessionId}\0`
    return [...this.live.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length))
  }

  /** Reads CI again for the commit the workspace is on, unless every check passed there or it is
   *  `justRead`. */
  async readOpenCi(
    sessionId: string,
    review: ChatReviewLink,
    justRead: string | null
  ): Promise<{ read: boolean; waiting: boolean }> {
    const directory = await this.deps.directory(sessionId)
    const stored = this.deps.records.plan(sessionId)
    if (directory === null || !stored) {
      return { read: false, waiting: false }
    }
    const { policy } = policyInForce(stored.baseline.policyText, await readPolicyText(directory))
    const checks = (policy?.checks ?? []).filter(({ ci }) => ci)
    const commit = checks.length > 0 ? await workspaceCommit(directory) : null
    const statuses = () => {
      const records = this.deps.records.results(sessionId)
      return checks.map(
        (check) => records.find(({ id }) => id === `ci:${commit}:${check.id}`)?.result.status
      )
    }
    const read =
      commit !== null && commit !== justRead && statuses().some((status) => status !== 'passed')
    if (read) {
      await this.readCi(sessionId, review, commit)
    }
    return { read, waiting: commit !== null && statuses().includes('pending') }
  }

  /** Reads CI for `head`; `null` means the commit the workspace is on. */
  async readCi(sessionId: string, review: ChatReviewLink, head: string | null): Promise<void> {
    const situation = await this.situation(sessionId)
    const checks = situation?.policy?.checks.filter(({ ci }) => ci) ?? []
    if (!situation || checks.length === 0) {
      return
    }
    const { directory, bindings } = situation
    const commit = head ?? (await workspaceCommit(directory))
    const input = commit && (await commitCheckInput(directory, commit))
    const reported = input && (await this.deps.readCi(directory, review, commit))
    if (!input || !reported || reported.length === 0) {
      return
    }
    for (const check of checks) {
      const { status, reason, url, startedAt } = ciOutcome(check.ci ?? [], reported)
      const recordId = `ci:${commit}:${check.id}`
      const known = this.deps.records.results(sessionId)
      const own = known.find(({ id }) => id === recordId)
      // A run from before this scope was approved can't speak for it.
      const inScope =
        situation.requirementsSince === null ||
        (startedAt !== null && startedAt >= situation.requirementsSince)
      const expected = checkExpectation(
        { check, files: [] },
        {
          ...bindings,
          input,
          requirementRevision: inScope ? bindings.requirementRevision : null
        }
      )
      const evidence = `ci:${commit.slice(0, 12)}:${check.id}`
      this.deps.records.saveResult(sessionId, recordId, {
        result: {
          ...expected,
          attempt: own?.result.attempt ?? lastAttempt(expected, known) + 1,
          status,
          reason,
          observedAt: this.time(),
          evidence: [{ id: evidence, digest: null }]
        },
        files: [],
        urls: url ? { [evidence]: url } : {}
      })
    }
  }

  /** Adds proposals, each replacing the one with its id. One that breaks the contract is refused. */
  suggest(sessionId: string, propose: () => Promise<readonly unknown[]>): Promise<void> {
    const added = this.addSuggestions(sessionId, propose)
    this.settle(
      sessionId,
      added.catch(() => undefined)
    )
    return added
  }

  private async addSuggestions(
    sessionId: string,
    propose: () => Promise<readonly unknown[]>
  ): Promise<void> {
    await this.begin(sessionId)
    const accepted: CheckSuggestion[] = (await propose()).map((each) =>
      checkSuggestionSchema.parse(each)
    )
    const stored = this.deps.records.plan(sessionId)
    if (!stored) {
      return
    }
    const ids = new Set(accepted.map(({ id }) => id))
    this.deps.records.savePlan(sessionId, {
      ...stored,
      suggestions: [...stored.suggestions.filter(({ id }) => !ids.has(id)), ...accepted].slice(
        -CHECK_SUGGESTION_LIMIT
      )
    })
  }

  /** What the workspace's present contents still need; null when the chat has nothing to check, or an
   *  empty list for one that `isShown`.
   *  `laterCalls`, asked once the files are read, are calls this judgement isn't about. Their runs
   *  don't count, and neither do files they may have changed. */
  async judge(
    sessionId: string,
    laterCalls: () => ReadonlySet<string> = () => new Set(),
    isShown = false
  ): Promise<JudgedChecks<StoredCheck> | null> {
    await this.settled(sessionId)
    const decisions = (await this.deps.decisions?.(sessionId)) ?? []
    const situation = await this.situation(sessionId, decisions, isShown)
    if (!situation) {
      return null
    }
    const later = laterCalls()
    const { plan, bindings, requirements, impactKnown } = situation
    return judgeChecks({
      plan,
      bindings: later.size === 0 ? bindings : { ...bindings, input: MOVED_ON },
      requirements,
      records: this.deps.records
        .results(sessionId)
        .filter(({ id }) => !later.has(id.split('#')[0] ?? id)),
      impactKnown,
      now: this.now()
    })
  }

  /** The chat's files as this process last read them: for a judgement, or around a run. */
  lastInput(sessionId: string): WorkspaceCheckInput['input'] | null {
    return this.lastRead.get(sessionId) ?? null
  }

  forget(sessionId: string): void {
    this.lastRead.delete(sessionId)
    this.deps.records.forget(sessionId)
  }

  /** One check's results and what they must match, for a consumer that judges them itself. */
  async evidence(sessionId: string, checkId: string): Promise<CheckEvidence | null> {
    const judged = await this.judge(sessionId)
    const expected = judged?.expectations.find((each) => each.checkId === checkId)
    if (!expected) {
      return null
    }
    const results = this.deps.records
      .results(sessionId)
      .flatMap(({ result }) => (result.checkId === checkId ? [result] : []))
    return { expected, results: results.slice(-16) }
  }

  private async startRun(
    sessionId: string,
    run: ShellRun,
    live: LiveRun
  ): Promise<Awaited<LiveRun['started']>> {
    await this.begin(sessionId)
    const directory = await this.deps.directory(sessionId)
    const stored = this.deps.records.plan(sessionId)
    if (directory === null || !stored) {
      return null
    }
    const text = await readPolicyText(directory)
    const { policy } = policyInForce(stored.baseline.policyText, text)
    const matched = (policy?.checks ?? []).flatMap((check) => {
      const read = check.run && permittedRun(run.command, check.run, directory, run.cwd)
      return read ? [{ check, read }] : []
    })
    if (matched.length === 0) {
      return null
    }
    const situation = await this.situation(sessionId)
    if (!situation) {
      return null
    }
    const before = situation.workspace
    const confirmed = !live.ended
    const checks = matched.map(({ check, read }): LiveCheck => {
      const expected = checkExpectation(
        { check, files: coveredFiles(situation.plan, check.id, read.files) },
        situation.bindings
      )
      const result: CheckResult = {
        ...expected,
        attempt: lastAttempt(expected, this.deps.records.results(sessionId)) + 1,
        status: 'pending',
        reason: null,
        observedAt: this.time(),
        evidence: [{ id: evidenceId('run', run.itemId), digest: null }]
      }
      const recordId = `${run.itemId}#${check.id}`
      this.deps.records.saveResult(sessionId, recordId, { result, files: read.files, urls: {} })
      return {
        recordId,
        check,
        files: read.files,
        result,
        blocked: !confirmed
          ? 'input_unconfirmed'
          : !read.placed && run.mayHaveMoved()
            ? 'folder_unknown'
            : null
      }
    })
    return { directory, before, checks }
  }

  private async endRun(
    sessionId: string,
    live: LiveRun,
    itemId: string,
    call: AgentJournalToolCallItem
  ): Promise<boolean> {
    const run = await live.started
    if (!run) {
      return false
    }
    const after = await readWorkspaceCheckInput(run.directory)
    this.lastRead.set(sessionId, after.input)
    const same = isSameCheckInput(run.before.input, after.input)
    const digest = /^[0-9a-f]{64}$/.test(call.output?.digest ?? '')
      ? (call.output?.digest ?? null)
      : null
    for (const { recordId, check, files, result, blocked } of run.checks) {
      const end = endOf(call, check)
      // A failure or a stop is worth showing as it is; only a pass needs certain inputs.
      const doubt = blocked ?? (same ? null : 'files_changed_during_run')
      this.deps.records.saveResult(sessionId, recordId, {
        result: {
          ...result,
          ...(end.status === 'passed' && doubt
            ? { status: 'unavailable' as const, reason: doubt }
            : end),
          observedAt: this.time(),
          evidence: [{ id: evidenceId('run', itemId), digest }]
        },
        files,
        urls: {}
      })
    }
    return true
  }

  /** The chat's plan against its files as they are now. */
  private async situation(
    sessionId: string,
    decisions: VerificationItem[] = [],
    isShown = false
  ): Promise<Situation | null> {
    const directory = await this.deps.directory(sessionId)
    const member = this.deps.member(sessionId)
    if (directory === null || !member || !this.deps.records.plan(sessionId)) {
      return null
    }
    const requirements = await this.requirements(sessionId)
    const stored = this.deps.records.plan(sessionId)
    if (!stored) {
      return null
    }
    const {
      policy,
      current,
      changed: policyChanged
    } = policyInForce(stored.baseline.policyText, await readPolicyText(directory))
    const isAsked = requirements.coverage !== 'none' || stored.suggestions.length > 0
    if (!policy && !isAsked && decisions.length === 0 && !isShown) {
      return null
    }
    const workspace = await readWorkspaceCheckInput(directory)
    this.lastRead.set(sessionId, workspace.input)
    const changed = await changedSince(directory, stored.baseline.workspace, workspace)
    const plan = planChecks({
      policy,
      policyChanged,
      currentPolicyDigest: current?.digest ?? null,
      changed,
      input: workspace.input,
      suggestions: stored.suggestions
    })
    return {
      directory,
      policy,
      plan: { ...plan, gaps: [...decisions, ...plan.gaps] },
      workspace,
      requirements,
      requirementsSince: stored.requirementsSince,
      impactKnown: changed !== null,
      bindings: {
        member,
        input: workspace.input,
        policyDigest: digestOf([policy?.digest ?? null, current?.digest ?? null]),
        requirementRevision: requirements.coverage === 'none' ? null : requirements.revision,
        localEnvironment: `local:${process.platform}-${process.arch}`
      }
    }
  }

  /** The approved behaviors, or the last ones known while their source can't answer. */
  private async requirements(sessionId: string): Promise<RequirementCoverage> {
    const answer = await this.deps.requirements?.(sessionId).catch((error: unknown) => {
      this.warn('reading approved requirements failed', sessionId, error)
      return null
    })
    const read = approvedRequirementsSchema.safeParse(answer)
    const stored = this.deps.records.plan(sessionId)
    if (!read.success) {
      return stored?.requirements
        ? { coverage: 'last-known', ...stored.requirements }
        : { coverage: 'none' }
    }
    if (stored && stored.requirements?.revision !== read.data.revision) {
      this.deps.records.savePlan(sessionId, {
        ...stored,
        requirements: read.data,
        requirementsSince: this.now()
      })
    }
    return { coverage: 'current', ...read.data }
  }

  private settle(sessionId: string, work: Promise<unknown>): void {
    const waiting = this.settling.get(sessionId) ?? new Set()
    waiting.add(work)
    this.settling.set(sessionId, waiting)
    void work.finally(() => {
      waiting.delete(work)
      if (waiting.size === 0) {
        this.settling.delete(sessionId)
      }
    })
  }

  /** Resolves once every run seen so far is read, so a judgement can't miss one that just ended. */
  private async settled(sessionId: string): Promise<void> {
    await Promise.all(this.settling.get(sessionId) ?? [])
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private time(): string {
    return new Date(this.now()).toISOString()
  }

  private warn(message: string, sessionId: string, error: unknown): void {
    this.deps.logger.warn(message, { scope: 'check-plan', sessionId, error })
  }
}
