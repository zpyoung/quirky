import {
  assessCheckResult,
  type CheckInput as ResultInput,
  type CheckResult
} from '@quirky/plugin-sdk/check-results'
import { buildRefusal } from '../observed-flow/match-queries'
import type { DescribedApproval } from '../observation/observation-contract'
import type { RunBinding } from '../observation/run-binding'
import type { SourceIdentity } from '../store/index-generation'
import type {
  AssessedResult,
  CheckCoverage,
  CheckInput,
  RecordedRun,
  RelatedTest
} from './check-contract'

/** Runs that one answer is about. */
export const MAX_RUNS = 8

/** An empty expectation is only reached by a result that can be read. */
function isCheckResult(value: unknown): value is CheckResult {
  return assessCheckResult(value, null).reasons[0] === 'malformed_expectation'
}

const unknownInput = (reason: string): ResultInput => ({ kind: 'unavailable', reason })

/** The input an index stands for, as far as the index knows it. */
function inputOf(source: SourceIdentity, recorded: ResultInput): ResultInput {
  if (source.kind === 'folder') {
    const same = recorded.kind === 'folder-manifest' && recorded.manifest === source.manifestDigest
    // Two ways to make a manifest give two digests for the same files.
    return same ? recorded : unknownInput('manifest_not_compared')
  }
  const head = source.tree === 'base' ? source.baseCommit : source.headCommit
  if (head === null || recorded.kind !== 'git-worktree') {
    return unknownInput('commit_unknown')
  }
  const clean = source.tree === 'head' || source.tree === 'base'
  return clean || recorded.head !== head
    ? { kind: 'git-worktree', base: recorded.base, head, changes: 'clean' }
    : unknownInput('changes_unknown')
}

/**
 * Compares a result with the code and the test in this index. What only its engine knows, such as
 * the environment, is taken as recorded.
 */
function assess(
  result: unknown,
  source: SourceIdentity,
  testDigest: string
): Pick<AssessedResult, 'applicability' | 'reasons' | 'checkId'> {
  if (!isCheckResult(result)) {
    return { checkId: null, ...assessCheckResult(result, null) }
  }
  const {
    status: _status,
    reason: _reason,
    observedAt: _at,
    evidence: _evidence,
    ...bound
  } = result
  const edited = result.testDigest !== null && result.testDigest !== testDigest
  return {
    checkId: result.checkId,
    ...assessCheckResult(result, {
      ...bound,
      // An edited test already makes a result old, whatever is known about the code.
      input: edited ? result.input : inputOf(source, result.input),
      testDigest
    })
  }
}

function assessedResults(
  results: CheckInput['results'],
  tests: readonly RelatedTest[],
  source: SourceIdentity,
  digestOfTest: (path: string) => string | null
): AssessedResult[] {
  return results.flatMap(({ test, result }) => {
    const related = tests.find(
      ({ path, symbol }) =>
        path === test.path && (test.symbol === undefined || symbol === test.symbol)
    )
    const digest = related ? digestOfTest(related.path) : null
    return related && digest !== null
      ? [{ test: related, ...assess(result, source, digest), link: 'declared' as const }]
      : []
  })
}

/** Approved runs of one workspace whose spans may still be read, the latest first. */
export function readableRuns(
  approvals: readonly DescribedApproval[],
  workspaceId: string
): { approvalId: string; binding: RunBinding }[] {
  return approvals
    .flatMap(({ approvalId, state, binding, approvedAt }) =>
      binding?.workspaceId === workspaceId && (state === 'active' || state === 'stopped')
        ? [{ approvalId, binding, at: approvedAt ?? 0 }]
        : []
    )
    .sort((a, b) => b.at - a.at)
    .map(({ approvalId, binding }) => ({ approvalId, binding }))
}

/** The latest runs of the workspace of an index, and whether they are of its build. */
export function runsBeside(
  approvals: readonly DescribedApproval[],
  source: SourceIdentity
): RecordedRun[] {
  return readableRuns(approvals, source.workspaceId)
    .slice(0, MAX_RUNS)
    .map(({ approvalId, binding }) => {
      const refused = buildRefusal(source, binding)
      return {
        approvalId,
        run: binding.run,
        build: refused === null ? 'same' : refused === 'build_mismatch' ? 'another' : 'not_proven'
      }
    })
}

function evidenceOf(
  results: readonly AssessedResult[],
  runs: readonly RecordedRun[]
): CheckCoverage['evidence'] {
  const some = (wanted: AssessedResult['applicability']) =>
    results.some(({ applicability }) => applicability === wanted)
  if (results.length > 0) {
    return some('applies')
      ? 'applies'
      : some('not-certifying')
        ? 'not_passed'
        : some('unavailable')
          ? 'unknown'
          : 'stale'
  }
  if (runs.length === 0) {
    return 'none'
  }
  return runs.some(({ build }) => build === 'same')
    ? 'recorded'
    : runs.every(({ build }) => build === 'another')
      ? 'stale'
      : 'unknown'
}

/** Tells code no test leads to from a test whose last known result is about another state. */
export function coverageOf(
  { tests, omitted: testsOmitted, cut }: { tests: RelatedTest[]; omitted: number; cut: boolean },
  known: {
    results: CheckInput['results']
    runs: RecordedRun[]
    source: SourceIdentity
    digestOfTest: (path: string) => string | null
  }
): CheckCoverage {
  const results = assessedResults(known.results, tests, known.source, known.digestOfTest)
  const shared = {
    tests,
    testsOmitted,
    results,
    resultsUnrelated: known.results.length - results.length
  }
  if (tests.length === 0) {
    return {
      ...shared,
      state: cut ? 'unknown' : 'uncovered',
      evidence: 'none',
      runs: [],
      next: cut ? 'look_for_test' : 'write_test'
    }
  }
  const evidence = evidenceOf(results, known.runs)
  return {
    ...shared,
    state: 'related_tests',
    evidence,
    runs: known.runs,
    next: evidence === 'stale' ? 'run_again' : 'review_test'
  }
}
