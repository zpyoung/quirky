import type { BehaviorChange } from '../behavior/behavior-contract'
import { digestOf } from '../content-digest'
import type { RunRule } from '../mapping/mapping-contract'
import type { EvaluatedLink } from '../mapping/mapping-currency'
import type { ApprovedObligations, Obligation } from '../mapping/obligations'
import { bindingDigest } from '../observation/run-binding'
import type { Place } from '../observed-flow/match-contract'
import { placeKey } from '../observed-flow/span-places'
import { changeAtLink, linkedPlaces } from '../verification/changed-links'
import { citedChange } from '../verification/compared-versions'
import type { CitedChange, RequirementProof } from '../verification/verification-contract'
import {
  DRIFT_LIMITS,
  type Counterexample,
  type DriftUnknown,
  type InsufficientEvidence,
  type RunRow,
  type ScenarioDrift
} from './drift-contract'
import { reproductionText } from './drift-text'
import type { JudgedRule, RunsOfRules } from './judged-runs'

type Judged = JudgedRule['judged'][number]

/** What one answer knows beside the runs. */
type DriftSurroundings = {
  projectKey: string
  objectiveId: string
  obligations: ApprovedObligations
  /** Counted links of the objective in the asked workspace. */
  links: readonly EvaluatedLink[]
  observed: RunsOfRules['observed']
  /** Null when no two versions were compared. */
  changes: readonly BehaviorChange[] | null
  /** By requirement. Null when nobody asked the verifier or it couldn't say. */
  proofs: ReadonlyMap<string, RequirementProof> | null
  asksVerifier: boolean
}

/** One rule with everything found about it, before a long answer is cut. */
export type RuleOutcome = {
  drift: ScenarioDrift
  findings: Counterexample[]
  /** In runs of the asked version and the one before it. */
  retries: number
  /** Something about those versions stays open, or no run is of the asked one. */
  isOpen: boolean
}

const WORDS = { text: 1000, sentences: 5 }
const FAILED_SHOWN = 8
const shortened = (text: string): string =>
  text.length > WORDS.text ? `${text.slice(0, WORDS.text)}…` : text

const placeOnly = ({ path, symbol }: Place): Place => ({ path, symbol })

/** Runs of other versions are listed, and say nothing about the asked one. */
const isAboutAsked = ({ run: { about } }: Judged) => about === 'this_index' || about === 'before'

function runRow({ run: { approvalId, binding, index, about }, judgement }: Judged): RunRow {
  const { source, environment, run, build, member } = binding
  return {
    approvalId,
    source,
    environment,
    run,
    build,
    member,
    about,
    generationId: index?.record.id ?? null,
    result: judgement.result
  }
}

/** One rule can stand on several links, and holds wherever one of them does. */
function ruleOf({ links: [first, ...others] }: JudgedRule): RunRule {
  const environments = [first, ...others].flatMap(({ expects }) => expects.environments)
  return { ...first.expects, environments: [...new Set(environments)] }
}

function changesAt(
  { evaluated }: JudgedRule,
  changes: readonly BehaviorChange[] | null
): { cited: CitedChange[] | null; omitted: number } {
  if (!changes) {
    return { cited: null, omitted: 0 }
  }
  const places = linkedPlaces(evaluated)
  const cited = changes.filter((change) => changeAtLink(change, places) === 'cited')
  return {
    cited: cited.slice(0, DRIFT_LIMITS.changes).map(citedChange),
    omitted: Math.max(0, cited.length - DRIFT_LIMITS.changes)
  }
}

function testsOf(
  { id }: Obligation,
  { links, obligations }: Pick<DriftSurroundings, 'links' | 'obligations'>
): Place[] {
  return links
    .flatMap(({ mapping, status, alternatives }) => {
      const now = alternatives[mapping.choice ?? 0]?.now
      const isTest = mapping.kind === 'test' && status.status === 'confirmed'
      return isTest && now && obligations.isFor(mapping, { id }) ? [placeOnly(now)] : []
    })
    .slice(0, DRIFT_LIMITS.tests)
}

function findingsIn(
  rule: JudgedRule,
  judged: Judged,
  changes: CitedChange[] | null,
  surroundings: DriftSurroundings
): Counterexample[] {
  const { obligation } = rule
  const { by, run, judgement } = judged
  const { repeated, linked, read } = judgement
  if (!obligation?.scenario || !linked || !read || !run.index) {
    return []
  }
  const { projectKey, objectiveId } = surroundings
  const { requirement, scenario, digest } = obligation
  const { now, confirmedForEarlierCode } = linked
  const generationId = run.index.record.id
  // Only the asked version has the changes that lead to it.
  const changed = run.about === 'this_index' ? changes : null
  const row = runRow(judged)
  const tests = testsOf(obligation, surroundings)
  return repeated.map(({ operation, completions, attempts, omitted }) => ({
    id: digestOf([
      'drift',
      'once',
      objectiveId,
      requirement.id,
      scenario.id,
      digest,
      bindingDigest(projectKey, run.binding),
      placeKey(now),
      operation
    ]),
    kind: 'observed_counterexample',
    requirementId: requirement.id,
    scenarioId: scenario.id,
    expected: {
      title: shortened(scenario.title),
      outcome: shortened(scenario.outcome),
      mustNot: [
        ...scenario.mustNot.slice(0, WORDS.sentences).map(shortened),
        ...(scenario.mustNot.length > WORDS.sentences ? ['…'] : [])
      ],
      rule: by.expects
    },
    guard:
      (changed?.length ?? 0) > 0 || confirmedForEarlierCode
        ? { changes: changed, confirmedForEarlierCode }
        : null,
    observed: { run: row, operation, place: placeOnly(now), completions, spans: attempts, omitted },
    citations: [
      { path: now.path, range: now.range, contentDigest: now.contentDigest, generationId }
    ],
    coverage: {
      spans: read.spans,
      complete: read.complete,
      conflicts: read.conflicts,
      configuration: 'not_recorded'
    },
    reproduce: { tests, text: reproductionText(tests, row, now.symbol, requirement.id) }
  }))
}

const PROOF_DOUBTS: Partial<Record<NonNullable<RequirementProof['coverage']>, DriftUnknown>> = {
  result_stale: 'result_stale',
  result_unavailable: 'result_unavailable',
  verification_unavailable: 'verification_unavailable'
}

/** What nobody can say about a rule, whatever single runs show. */
function doubtsOfRule(
  { links }: JudgedRule,
  proof: RequirementProof | null,
  { observed, asksVerifier, obligations }: DriftSurroundings
): { proof: DriftUnknown[]; runs: DriftUnknown[] } {
  const doubt = proof
    ? proof.coverage && PROOF_DOUBTS[proof.coverage]
    : asksVerifier
      ? 'verification_unavailable'
      : null
  const isOutdated = links.every((link) => {
    const { state } = obligations.standingOf(link)
    return state === 'changed' || state === 'gone'
  })
  return {
    proof: doubt ? [doubt] : [],
    runs: isOutdated
      ? ['rule_outdated']
      : observed === 'unavailable'
        ? ['runs_unavailable']
        : observed === 'none'
          ? ['no_run']
          : []
  }
}

function doubtsOfRun({ run, judgement }: Judged): InsufficientEvidence[] {
  const { approvalId, binding, about } = run
  return judgement.doubts.flatMap(({ reason, ...detail }) =>
    // A retry has a row of its own, and an outdated rule is about no run.
    reason === 'retried' || reason === 'rule_outdated'
      ? []
      : [{ reason, run: binding.run, approvalId, about, ...detail }]
  )
}

/** Puts what the runs, the code and the verifier say about one rule beside each other. */
export function outcomeOfRule(rule: JudgedRule, surroundings: DriftSurroundings): RuleOutcome {
  const { obligation, requirementId, scenarioId, links, place, confirmedForEarlierCode } = rule
  const { judged } = rule
  const asked = judged.filter(isAboutAsked)
  const { cited, omitted } = changesAt(rule, surroundings.changes)
  const proof = surroundings.proofs?.get(requirementId) ?? null
  const doubts = doubtsOfRule(rule, proof, surroundings)
  const findings = asked.flatMap((one) => findingsIn(rule, one, cited, surroundings))
  const retries = asked.flatMap(({ run, judgement }) =>
    judgement.retries.map((one) => ({
      run: run.binding.run,
      approvalId: run.approvalId,
      about: run.about,
      ...one,
      failed: one.failed.slice(0, FAILED_SHOWN),
      failedOmitted: Math.max(0, one.failed.length - FAILED_SHOWN)
    }))
  )
  const ofRuns = judged.filter(({ run }) => run.about !== 'another_version').flatMap(doubtsOfRun)
  const insufficient: InsufficientEvidence[] = [
    ...[...doubts.runs, ...doubts.proof].map((reason) => ({ reason })),
    ...ofRuns
  ]
  const expects = ruleOf(rule)
  return {
    drift: {
      requirementId,
      scenarioId,
      title: obligation?.scenario ? shortened(obligation.scenario.title) : null,
      rule: {
        linkId: links[0].linkId,
        mappingId: links[0].id,
        expects,
        place: place && placeOnly(place),
        confirmedForEarlierCode
      },
      changes: cited,
      changesOmitted: omitted,
      counterexamples: findings.slice(0, DRIFT_LIMITS.findings).map(({ id }) => id),
      counterexamplesOmitted: Math.max(0, findings.length - DRIFT_LIMITS.findings),
      missingCheck: proof && proof.coverage === 'no_result',
      retries: retries.slice(0, DRIFT_LIMITS.retries),
      retriesOmitted: Math.max(0, retries.length - DRIFT_LIMITS.retries),
      insufficient: insufficient.slice(0, DRIFT_LIMITS.insufficient),
      insufficientOmitted: Math.max(0, insufficient.length - DRIFT_LIMITS.insufficient),
      runs: judged.slice(0, DRIFT_LIMITS.runs).map(runRow),
      runsOmitted: Math.max(0, judged.length - DRIFT_LIMITS.runs),
      proof: proof && {
        verified: proof.verified,
        contradicted: proof.contradicted,
        coverage: proof.coverage,
        evidenceId: proof.evidenceId
      }
    },
    findings,
    retries: retries.length,
    isOpen: insufficient.length > 0 || !judged.some(({ run }) => run.about === 'this_index')
  }
}
