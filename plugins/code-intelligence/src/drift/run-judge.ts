import type { FlowBudget } from '../flow/flow-budget'
import { IndexedCode } from '../mapping/indexed-code'
import type { RunRule } from '../mapping/mapping-contract'
import type { StoredMapping } from '../mapping/mapping-store'
import type { ApprovedObligations } from '../mapping/obligations'
import type { ObservedRun } from '../observation/observations'
import { MATCH_LIMITS } from '../observed-flow/match-contract'
import { runCoverage } from '../observed-flow/match-coverage'
import { readEvidenceFiles } from '../observed-flow/run-evidence-files'
import { placeKey, PlaceFinder } from '../observed-flow/span-places'
import type { MappingQuestion } from '../mapping/mapping-answer'
import type { PinnedIndex } from '../flow/pinned-index'
import {
  linkedFunction,
  type ComparableRun,
  type FunctionDoubt,
  type LinkedFunction
} from './comparable-runs'
import { judgeOnce, type OnceDoubt, type OnceJudgement, type PlacedRun } from './once-rule'

/** A confirmed link with the rule that recorded runs are held against. */
export type RuledLink = StoredMapping & { expects: RunRule }

type ComparisonDoubt =
  | FunctionDoubt
  | 'rule_outdated'
  | 'other_environment'
  | 'build_not_indexed'
  | 'runs_unavailable'
export type JudgeDoubt = OnceDoubt | { reason: ComparisonDoubt }

export type JudgedRun = Omit<OnceJudgement, 'doubts'> & {
  doubts: JudgeDoubt[]
  /** The linked function in the build of this run. */
  linked: LinkedFunction | null
  /** What was read of the run. Null when its spans weren't, because they can't be compared. */
  read: {
    /** An answer is only of use while the run is still at this revision. */
    revision: number
    spans: ReturnType<typeof runCoverage>['spans']
    complete: boolean
    /** Spans that arrived with two contents, of which the first counts. */
    conflicts: number
  } | null
}

type ReadRun = PlacedRun & {
  run: ObservedRun
  /** By function, because several scenarios can have a rule for one. */
  judgements: Map<string, OnceJudgement>
}

const incomparable = (
  reason: ComparisonDoubt,
  linked: LinkedFunction | null = null
): JudgedRun => ({
  result: 'unknown',
  repeated: [],
  retries: [],
  doubts: [{ reason }],
  linked,
  read: null
})

/**
 * Holds confirmed rules against recorded runs, for one question. Whatever can't be compared gives a
 * reason and never a finding. Each index and each run is read once, however many rules need it.
 */
export class RunJudge {
  private readonly codes = new Map<number, IndexedCode>()
  private readonly runs = new Map<string, ReadRun>()

  constructor(
    private readonly question: MappingQuestion,
    private readonly obligations: ApprovedObligations,
    private readonly budget: FlowBudget
  ) {}

  async judge(rule: RuledLink, { approvalId, binding, index }: ComparableRun): Promise<JudgedRun> {
    const { state } = this.obligations.standingOf(rule)
    if (state === 'changed' || state === 'gone') {
      return incomparable('rule_outdated')
    }
    if (!rule.expects.environments.includes(binding.environment)) {
      return incomparable('other_environment')
    }
    if (!index) {
      return incomparable('build_not_indexed')
    }
    const code = this.codeOf(index)
    const approved = { obligations: this.obligations, sourceDigest: null }
    const linked = linkedFunction(rule, approved, code)
    if (typeof linked === 'string') {
      return incomparable(linked)
    }
    const placed = await this.placed(approvalId, rule.expects.steps, index, code)
    if (!placed) {
      return incomparable('runs_unavailable', linked)
    }
    const { run, judgements } = placed
    const { spans, whole, refused } = runCoverage(run)
    const place = placeKey(linked.now)
    const judgement = judgements.get(place) ?? judgeOnce(placed, linked.now)
    judgements.set(place, judgement)
    return {
      ...judgement,
      linked,
      read: {
        revision: run.revision,
        spans,
        complete: whole && run.unread === 0,
        conflicts: refused.revision_conflict
      }
    }
  }

  private codeOf(index: PinnedIndex): IndexedCode {
    const known = this.codes.get(index.partition)
    const code = known ?? new IndexedCode(index, this.question.open.store, this.budget)
    this.codes.set(index.partition, code)
    return code
  }

  /** The spans of a run beside the code of its build. Null when the owner ended it meanwhile. */
  private async placed(
    approvalId: string,
    steps: string | undefined,
    { partition }: PinnedIndex,
    { modules }: IndexedCode
  ): Promise<ReadRun | null> {
    const key = `${approvalId} ${steps ?? ''}`
    const known = this.runs.get(key)
    if (known) {
      return known
    }
    const { context, open, projectKey } = this.question
    const run = open.observations.run(projectKey, approvalId, undefined, MATCH_LIMITS.spans)
    if (typeof run === 'string') {
      return null
    }
    const { workspaceId } = run.binding
    const chosen = steps === undefined ? [] : [{ relativePath: steps }]
    const files = await readEvidenceFiles(context, projectKey, workspaceId, chosen, run)
    const { store } = open
    const finder = new PlaceFinder(projectKey, store, partition, modules, files, this.budget)
    const placed = { run, places: await finder.ofAll(run.spans), judgements: new Map() }
    this.runs.set(key, placed)
    return placed
  }
}
