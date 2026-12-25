import type {
  BotAssignmentEvidence,
  BotAssignmentEvidenceKind,
  BotAssignmentEvidenceRef,
  BotAssignmentResult,
  BotAssignmentVerdict,
  BotAssignmentView
} from '../../shared/bots/bot-assignment-types'
import type { MercuryAssignmentPort } from '../mercury-tools/mercury-assignment-port'
import { parentWake, subjectWake } from './bot-assignment-briefs'
import { BotAssignmentLifecycle } from './bot-assignment-lifecycle'
import { assignmentBlockers, completionBlockers } from './bot-assignment-readiness'
import { assertIndependentReviewer, refuseAssignment } from './bot-assignment-rules'
import { stableHash, type BotAssignmentRow } from './bot-assignment-store'
import type { BotAssignmentCaller } from './bot-assignments'
import { isSameCommit } from './bot-commit-identity'

export type BotAssignmentResultInput = {
  assignmentId: string
  /** The carrier's own ID for this outcome, so a second delivery of it is the same result. */
  resultId: string
  attempt: number
  summary: string
  commitSha?: string | null
  prUrl?: string | null
  refs?: BotAssignmentEvidenceRef[]
}

export type BotAssignmentEvidenceInput = {
  /** The assignment whose work is judged. */
  assignmentId: string
  /** The review, monitor or triage assignment whose carrier judged it. */
  fromAssignmentId: string
  kind: BotAssignmentEvidenceKind
  verdict: BotAssignmentVerdict
  commitSha?: string | null
  refs?: BotAssignmentEvidenceRef[]
}

export type BotAssignmentOutcome = { status: 'accepted' | 'duplicate'; view: BotAssignmentView }

const JUDGE_KINDS: Readonly<Record<BotAssignmentEvidenceKind, readonly string[]>> = {
  reproduction: ['triage'],
  review: ['review'],
  checks: ['review', 'monitor'],
  monitor: ['monitor']
}

/** Verdicts a CI rerun can change without a new commit; a review stands until the head moves. */
const RERUN_KINDS: ReadonlySet<BotAssignmentEvidenceKind> = new Set(['checks', 'monitor'])

function assertBot(caller: BotAssignmentCaller, row: BotAssignmentRow): void {
  if (caller.kind !== 'bot' || caller.botId !== row.botId) {
    refuseAssignment('not-yours', `Only the bot carrying ${row.assignmentId} reports on it.`)
  }
}

/**
 * Results, evidence and completion. Each assignment accepts one result per attempt and completes
 * once, conditionally on the revision its caller read and on evidence bound to the current head
 * commit; a new commit stales that evidence, so a ready result never outlives the commit it judged.
 */
export class BotAssignments extends BotAssignmentLifecycle implements MercuryAssignmentPort {
  async submitResult(
    caller: BotAssignmentCaller,
    input: BotAssignmentResultInput
  ): Promise<BotAssignmentOutcome> {
    const row = this.require(input.assignmentId)
    assertBot(caller, row)
    const hash = stableHash({
      assignmentId: input.assignmentId,
      resultId: input.resultId,
      attempt: input.attempt,
      summary: input.summary,
      commitSha: input.commitSha ?? null,
      prUrl: input.prUrl ?? null,
      refs: input.refs ?? []
    })
    const status = this.rows.write(() => {
      const prior = this.rows
        .results(row.assignmentId)
        .find(({ result }) => result.resultId === input.resultId)
      if (prior !== undefined) {
        if (prior.hash !== hash) {
          refuseAssignment('conflict', `Result ${input.resultId} was reported with other content.`)
        }
        return 'duplicate' as const
      }
      const current = this.require(row.assignmentId)
      if (current.state === 'canceled') {
        refuseAssignment('canceled', `Assignment ${row.assignmentId} was canceled.`)
      }
      if (current.state === 'done') {
        refuseAssignment('competing-result', 'It is done; a second result is refused.')
      }
      if (input.attempt !== current.attempt) {
        refuseAssignment(
          'stale-attempt',
          `Attempt ${input.attempt} was retired; attempt ${current.attempt} carries it now.`
        )
      }
      if (this.rows.acceptedResult(current.assignmentId) !== null) {
        refuseAssignment('competing-result', 'This attempt already has an accepted result.')
      }
      const commitSha = input.commitSha ?? null
      if (current.kind === 'implement' && commitSha === null) {
        refuseAssignment('not-ready', 'An implementation result names the commit it delivers.')
      }
      if (commitSha !== null && current.pastHeads.some((past) => isSameCommit(past, commitSha))) {
        refuseAssignment(
          'stale-commit',
          `The head moved past ${commitSha} to ${current.headSha}; report that commit instead.`
        )
      }
      const at = this.now()
      const result: BotAssignmentResult = {
        resultId: input.resultId,
        attempt: input.attempt,
        summary: input.summary,
        commitSha,
        prUrl: input.prUrl ?? null,
        refs: input.refs ?? [],
        at
      }
      if (commitSha !== null && current.kind === 'implement') {
        this.moveHead(current, commitSha)
      }
      this.rows.insertResult(current.assignmentId, result, hash)
      this.deps.bots.addActivity(current.itemId, 'note', `Result ${input.resultId} accepted`)
      const parent = this.parentOf(current)
      if (parent?.state === 'open') {
        this.owe(parentWake(parent, current, `result:${input.resultId}`, 'reported a result'))
      }
      return 'accepted' as const
    })
    await this.sendWakes()
    return { status, view: this.view(this.require(row.assignmentId)) }
  }

  /** Records review, checks, monitoring or reproduction evidence at one exact commit. */
  async recordEvidence(
    caller: BotAssignmentCaller,
    input: BotAssignmentEvidenceInput
  ): Promise<BotAssignmentOutcome> {
    const judge = this.require(input.fromAssignmentId)
    assertBot(caller, judge)
    const status = this.rows.write(() => {
      const subject = this.require(input.assignmentId)
      this.assertJudge(subject, judge, input.kind)
      let commitSha = input.commitSha ?? null
      if (input.kind !== 'reproduction') {
        if (commitSha === null || subject.headSha === null) {
          refuseAssignment('not-ready', 'Evidence names the commit it judged, once one exists.')
        }
        // only Quirky's own PR refresh moves the head, never a commit a judge names
        if (!isSameCommit(commitSha, subject.headSha)) {
          refuseAssignment(
            'stale-commit',
            `The head is ${subject.headSha} now; judge that commit instead of ${commitSha}.`
          )
        }
        // readiness and staling match evidence to the head by its exact spelling
        commitSha = subject.headSha
      } else {
        commitSha = null
      }
      const refs = input.refs ?? []
      const recorded = this.rows
        .evidence(subject.assignmentId)
        .filter(
          (entry) =>
            entry.fromAssignmentId === judge.assignmentId &&
            entry.kind === input.kind &&
            (commitSha === null ||
              (entry.commitSha !== null && isSameCommit(entry.commitSha, commitSha)))
        )
      const prior = recorded.find((entry) => entry.state === 'valid')
      if (prior !== undefined) {
        if (prior.verdict === input.verdict && stableHash(prior.refs) === stableHash(refs)) {
          return 'duplicate' as const
        }
        if (!RERUN_KINDS.has(input.kind)) {
          refuseAssignment('conflict', 'That evidence was recorded with another verdict.')
        }
        this.rows.replaceEvidence(prior.id)
      }
      const key = {
        subject: subject.assignmentId,
        from: judge.assignmentId,
        kind: input.kind,
        commitSha
      }
      const id = `bevd_${stableHash(recorded.length === 0 ? key : { ...key, sequence: recorded.length }).slice(0, 32)}`
      const evidence: BotAssignmentEvidence = {
        id,
        assignmentId: subject.assignmentId,
        kind: input.kind,
        verdict: input.verdict,
        commitSha,
        fromAssignmentId: judge.assignmentId,
        refs,
        state: 'valid',
        at: this.now()
      }
      this.rows.insertEvidence(evidence)
      const current = this.require(subject.assignmentId)
      if (current.state === 'open' && current.assignmentId !== judge.assignmentId) {
        this.owe(
          subjectWake(
            current,
            `evidence:${id}`,
            `${input.kind} ${input.verdict} at ${commitSha ?? 'no commit'}`
          )
        )
      }
      return 'accepted' as const
    })
    await this.sendWakes()
    return { status, view: this.view(this.require(input.assignmentId)) }
  }

  private assertJudge(
    subject: BotAssignmentRow,
    judge: BotAssignmentRow,
    kind: BotAssignmentEvidenceKind
  ): void {
    if (judge.state === 'canceled' || subject.state === 'canceled') {
      refuseAssignment('canceled', 'Evidence on a canceled assignment is refused.')
    }
    const root = this.rows.get(subject.rootAssignmentId)
    if (root?.state !== 'open' || judge.rootAssignmentId !== subject.rootAssignmentId) {
      refuseAssignment('closed', 'Evidence counts only while its assignment tree is open.')
    }
    const judgesItself = kind === 'reproduction' && judge.assignmentId === subject.assignmentId
    if (
      !JUDGE_KINDS[kind].includes(judge.kind) ||
      (!judgesItself && judge.reviewOf !== subject.assignmentId)
    ) {
      refuseAssignment('not-yours', `Assignment ${judge.assignmentId} does not judge this work.`)
    }
    if (kind === 'review') {
      assertIndependentReviewer(this.carrier(subject), this.carrier(judge))
    }
  }

  /** A new head commit: earlier evidence stops counting, and whoever relies on it hears so. */
  private moveHead(row: BotAssignmentRow, headSha: string): void {
    if (row.headSha !== null && isSameCommit(row.headSha, headSha)) {
      return
    }
    const at = this.now()
    const pastHeads = row.pastHeads.filter((past) => !isSameCommit(past, headSha))
    // each wake key is taken in once, so a head that may have been seen before needs its own
    const seenBefore = row.attempt > 1 || pastHeads.length < row.pastHeads.length
    const move = seenBefore ? `${headSha}:r${row.revision}` : headSha
    if (row.headSha !== null) {
      pastHeads.push(row.headSha)
    }
    if (!this.rows.update(row, { headSha, pastHeads }, at)) {
      refuseAssignment('stale-revision', 'It changed; read it again and retry.')
    }
    this.rows.staleEvidence(row.assignmentId, headSha)
    if (row.state === 'open') {
      this.rows.supersedeResults(row.assignmentId, headSha)
    }
    const short = headSha.slice(0, 12)
    if (row.headSha !== null) {
      this.deps.bots.addActivity(
        row.itemId,
        'note',
        `New commit ${short}; earlier evidence is stale`
      )
      for (const judge of this.rows.tree(row.rootAssignmentId)) {
        if (judge.reviewOf === row.assignmentId && judge.state !== 'canceled') {
          this.owe(
            subjectWake(
              judge,
              `head:${row.assignmentId}:${move}`,
              `the work you judge moved to ${short}; judge it again`
            )
          )
        }
      }
      const parent = this.parentOf(row)
      if (parent?.state === 'open') {
        this.owe(parentWake(parent, row, `head:${move}`, `moved to commit ${short}`))
      }
    }
  }

  /** The head a PR moved to, from Quirky's PR refresh or Shepherd; only open trees follow it. */
  async observePullRequestHead(prUrl: string, headSha: string): Promise<number> {
    let moved = 0
    this.rows.write(() => {
      for (const row of this.rows.withPullRequest(prUrl)) {
        const root = this.rows.get(row.rootAssignmentId)
        const known = row.headSha !== null && isSameCommit(row.headSha, headSha)
        if (row.kind === 'implement' && root?.state === 'open' && !known) {
          this.moveHead(row, headSha)
          moved += 1
        }
      }
    })
    await this.sendWakes()
    return moved
  }

  /**
   * Completes an assignment once, from the revision its caller read, and only when nothing blocks
   * it. A root's completion is a ready result for you; merging, releasing or deploying it stays
   * with your own rules.
   */
  async complete(
    caller: BotAssignmentCaller,
    assignmentId: string,
    expectedRevision: number
  ): Promise<BotAssignmentOutcome> {
    const row = this.require(assignmentId)
    if (caller.kind === 'bot') {
      assertBot(caller, row)
    }
    const status = this.rows.write(() => {
      const current = this.require(assignmentId)
      if (current.state === 'done') {
        return 'duplicate' as const
      }
      if (current.state === 'canceled') {
        refuseAssignment('canceled', `Assignment ${assignmentId} was canceled.`)
      }
      if (current.revision !== expectedRevision) {
        refuseAssignment(
          'stale-revision',
          `It is at revision ${current.revision}, not ${expectedRevision}; read it again.`
        )
      }
      const blockers = completionBlockers(current, this.rows, this.now())
      if (blockers.length > 0) {
        refuseAssignment('not-ready', `Not ready: ${blockers.join(', ')}.`)
      }
      if (!this.rows.update(current, { state: 'done' }, this.now())) {
        refuseAssignment('stale-revision', 'It changed; read it again and retry.')
      }
      const parent = this.parentOf(current)
      if (parent?.state === 'open') {
        this.owe(parentWake(parent, current, `done:r${current.revision}`, 'done'))
      }
      return 'accepted' as const
    })
    const done = this.require(assignmentId)
    if (status === 'accepted') {
      const result = this.rows.acceptedResult(assignmentId)
      const summary = (result?.summary ?? 'Done').slice(0, 300)
      if (done.parentAssignmentId === null) {
        this.deps.log?.(done.botId, {
          event: 'assignment-ready',
          assignmentId,
          prUrl: result?.prUrl ?? null,
          headSha: done.headSha
        })
      }
      await this.afterSettled(
        [done],
        'done',
        done.parentAssignmentId === null ? `Ready for you: ${summary}` : summary
      )
    }
    return { status, view: this.view(done) }
  }

  private parentOf(row: BotAssignmentRow): BotAssignmentRow | null {
    return row.parentAssignmentId === null ? null : this.rows.get(row.parentAssignmentId)
  }

  view(row: BotAssignmentRow): BotAssignmentView {
    const item = this.deps.bots.getItem(row.itemId)
    return {
      assignmentId: row.assignmentId,
      botId: row.botId,
      itemId: row.itemId,
      title: row.title,
      kind: row.kind,
      executor: row.executor,
      owner: row.owner,
      workstreamId: row.workstreamId,
      parentAssignmentId: row.parentAssignmentId,
      rootAssignmentId: row.rootAssignmentId,
      depth: row.depth,
      acceptance: row.acceptance,
      permittedActions: row.permittedActions,
      deadlineAt: row.deadlineAt,
      budgetRef: row.budgetRef,
      reviewOf: row.reviewOf,
      state: row.state,
      revision: row.revision,
      attempt: row.attempt,
      headSha: row.headSha,
      blockers: assignmentBlockers(row, this.rows, this.now()),
      result: this.rows.acceptedResult(row.assignmentId),
      evidence: this.rows.evidence(row.assignmentId),
      usage: { turns: item?.turns ?? 0, rewakes: item?.rewakes ?? 0 },
      cancelReason: row.cancelReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    }
  }

  viewsForBot(botId: string): BotAssignmentView[] {
    return this.rows.forBot(botId).map((row) => this.view(row))
  }

  viewsForWorkstream(workstreamId: string): BotAssignmentView[] {
    return this.rows.forWorkstream(workstreamId).map((row) => this.view(row))
  }
}
