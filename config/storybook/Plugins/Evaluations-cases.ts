import type { z } from 'zod'
import {
  fail,
  finishedMs,
  now,
  ok,
  startedMs,
  unavailable,
  type CommandOutcome,
  type inputSchema
} from './Evaluations-samples'

const datasetCase = {
  caseKey: 'case-artifacts',
  title: 'Reject a mismatched artifact manifest',
  label: 'defect',
  family: 'release-artifacts',
  partition: 'development',
  status: 'admitted',
  exposures: [],
  verified: 'passed',
  risk: 'low',
  difficulty: 'medium',
  origin: 'historical'
}
const caseDocuments = {
  requirements: 'Verify that every packaged artifact matches the checksum in the release manifest.',
  tests: 'A mismatched checksum must prevent packaging; a matching artifact must be accepted.'
}
const caseDetail = {
  ...datasetCase,
  revision: 2,
  digest: '95e282b055a09254',
  taskClass: 'review',
  repository: 'release-tools',
  provenance: {
    origin: 'historical',
    sources: [{ kind: 'issue', id: 'REL-214' }],
    confirmation: { detail: 'Verified against the published manifest.' }
  },
  documents: [
    { id: 'requirements', audience: 'participant' },
    { id: 'tests', audience: 'evaluator' }
  ],
  checks: [{ part: 'defect', passed: true }],
  earlierEvents: 0,
  history: []
}
const comparison = {
  reviewId: 'review-artifacts',
  name: 'Artifact reviewers',
  state: 'finished',
  purpose: 'search',
  armNames: ['Reference reviewer', 'Concise reviewer'],
  done: 12,
  planned: 12,
  createdAt: startedMs
}
const reviewerPlan = {
  budget: { maxReviews: 12, minutesPerReview: 3, maxSpend: null },
  repeats: 2,
  rubric: { version: 1, lineWindow: 5, sharedWords: 3 },
  arms: comparison.armNames.map((name, index) => ({
    name,
    agent: 'Codex',
    model: 'gpt-5',
    effort: 'medium',
    tools: [],
    skills: [],
    prompt: index === 0 ? 'Review the complete release checklist.' : 'Focus on checksum agreement.'
  }))
}
const experiment = {
  experimentId: 'experiment-artifacts',
  name: 'Release checks baseline',
  state: 'finished',
  isSample: false,
  folders: 0,
  attempts: 12,
  done: 12,
  tested: 12,
  createdAt: startedMs
}
const experimentPlan = {
  name: experiment.name,
  intendedChange: 'Run an artifact-first review against the existing checklist.',
  purpose: 'search',
  taskClass: 'review',
  risk: 'low',
  repetitions: 2,
  minimumEvidence: { units: 6, maximumOmittedShare: 0.1 },
  limits: { costMicros: 15_000_000 },
  trialTimeoutMs: 60_000,
  metrics: [],
  constraints: [],
  environment: 'Release workshop',
  providers: 'Local evaluation fixture',
  sharedSettings: 'Same pinned manifest and checks for each trial.',
  author: { id: 'Desktop app' },
  baseline: { name: 'Reference', setup: 'Run the complete release checklist.' },
  candidates: [
    { name: 'Artifact-first', setup: 'Compare checksums before the rest of the checklist.' }
  ]
}
const search = {
  searchId: 'search-artifacts',
  name: 'Lower-cost release verification',
  state: 'planned',
  drafts: 4,
  folders: 0,
  createdAt: startedMs
}
const searchPlan = {
  search,
  preview: { problem: 'no_freeze' },
  progress: null,
  brief: null,
  start: null,
  file: {
    question: 'Can a shorter reviewer setup keep artifact validation reliable?',
    target: { metric: 'cost', value: null },
    metrics: [],
    constraints: [],
    baseline: { name: 'Release checks baseline' },
    mayChange: ['reviewer.instructions'],
    mayNotChange: ['artifact-validation'],
    minimumUnits: 6,
    trialTimeoutMs: 60_000,
    limits: { costMicros: 20_000_000, attemptCostMicros: 800_000 },
    environment: 'Release workshop',
    providers: 'Local evaluation fixture',
    sharedSettings: 'Same pinned manifest and checks for each trial.',
    author: { id: 'Desktop app' }
  }
}
const baselineDigest = 'release-checks-reference'
const candidateDigest = 'release-checks-artifact-first'
const frontierRow = {
  name: 'Artifact-first',
  configuration: candidateDigest,
  isBaseline: false,
  canChoose: false,
  standing: 'frontier',
  tiedWith: [],
  unclearAgainst: [],
  measurements: { cost: { value: 220_000, low: 200_000, high: 240_000, samples: [6] } }
}
const costMetric = {
  id: 'cost',
  unit: 'usd-micros',
  category: 'cost',
  direction: 'minimize',
  tolerance: 0,
  limit: null
}
const frontier = {
  frontierId: 'frontier-artifacts',
  taskClass: 'review',
  risk: 'low',
  partition: 'development',
  nature: 'simulated',
  origin: 'recorded',
  limited: [],
  best: 1,
  candidates: 2,
  candidate: null,
  isChoiceOutdated: false,
  builtAt: now
}
const frontierRows = [
  {
    ...frontierRow,
    name: 'Reference',
    configuration: baselineDigest,
    isBaseline: true,
    standing: 'dominated',
    beatenBy: [{ name: frontierRow.name, better: ['cost'] }],
    measurements: { cost: { value: 340_000, low: 320_000, high: 360_000, samples: [6] } }
  },
  frontierRow
]

const deployment = {
  deploymentId: 'deployment-artifacts',
  name: 'Artifact-first shadow rollout',
  phase: 'shadow',
  isCandidateSelected: false,
  isQualified: false
}
const selectionRule = {
  name: 'Low-risk release fixes',
  cohort: { taskClass: 'bug-fix', risk: 'low' },
  targetCount: 1
}
const selectedRoute = {
  kind: 'target',
  configurationDigest: candidateDigest,
  rollbackDigest: baselineDigest,
  model: 'gpt-5'
}
export const evaluationDecisionDestinations = {
  frontier: `tradeoff:${frontier.frontierId}`,
  frontierEntry: `entry:${frontierRow.configuration}`,
  deployment: `deployment:${deployment.deploymentId}`
}

const pausedRoute = {
  kind: 'paused',
  configurationDigest: null,
  rollbackDigest: baselineDigest,
  model: null,
  reasons: [{ code: 'selection_disabled', subject: null }]
}

export function createEvaluationCaseCommands(
  empty: boolean,
  readOnly: boolean,
  scenario: 'vault-key-lost' | 'selection-disabled' | null
) {
  let lostKey = scenario === 'vault-key-lost'
  let caseRemoved = false
  const selectionDisabled = scenario === 'selection-disabled'
  let selectionEnabled = !empty && !selectionDisabled

  return (id: string, input: z.infer<typeof inputSchema>): CommandOutcome | undefined => {
    switch (id) {
      case 'datasets.read': {
        if (lostKey && !readOnly) {
          return ok({ problem: 'vault_key_lost' })
        }
        const hasCase = !empty && !caseRemoved
        if (input.view === 'run-outputs') {
          return ok({ outputs: [] })
        }
        if (!readOnly && hasCase && input.caseKey === datasetCase.caseKey) {
          if (input.view === 'case') {
            return ok(caseDetail)
          }
          if (input.view === 'text' && input.document) {
            return ok({ text: caseDocuments[input.document], nextOffset: null })
          }
        }
        if (input.view !== 'list') {
          return fail(unavailable)
        }
        return ok(
          readOnly
            ? { counts: { admitted: hasCase ? 1 : 0 } }
            : {
                cases: hasCase ? [datasetCase] : [],
                total: hasCase ? 1 : 0,
                offset: 0,
                pageSize: 25,
                families: hasCase
                  ? [{ family: datasetCase.family, partition: datasetCase.partition }]
                  : [],
                familyCount: hasCase ? 1 : 0,
                freeze: null,
                blockers: ['no_freeze'],
                experiments: 0,
                unreplayable: 0
              }
        )
      }
      case 'datasets.act':
        if (!readOnly && lostKey && input.action === 'delete-unreadable') {
          lostKey = false
          caseRemoved = true
          return ok({ ok: true })
        }
        return fail(unavailable)
      case 'reviews.read':
        if (
          input.view === 'experiment' &&
          input.reviewId === comparison.reviewId &&
          !empty &&
          !readOnly
        ) {
          return ok({
            experiment: {
              ...comparison,
              planDigest: '62d88926ba',
              approvedAt: startedMs,
              approvedBy: 'Desktop app'
            },
            plan: reviewerPlan
          })
        }
        return input.view === 'list'
          ? ok(
              readOnly
                ? { counts: { finished: empty ? 0 : 1 } }
                : { experiments: empty ? [] : [comparison] }
            )
          : fail(unavailable)
      case 'experiments.read':
        if (
          input.view === 'experiment' &&
          input.experimentId === experiment.experimentId &&
          !empty &&
          !readOnly
        ) {
          return ok({
            experiment,
            plan: experimentPlan,
            spentWithoutResult: 0,
            foldersElsewhere: 0
          })
        }
        return input.view === 'list'
          ? ok(
              readOnly
                ? { counts: { open: 0, ended: empty ? 0 : 1, folders: 0 } }
                : { experiments: empty ? [] : [experiment], folders: 0 }
            )
          : fail(unavailable)
      case 'searches.read':
        if (input.view === 'search' && input.searchId === search.searchId && !readOnly && !empty) {
          return ok(searchPlan)
        }
        return input.view === 'list'
          ? ok(
              readOnly
                ? { counts: { open: empty ? 0 : 1, ended: 0 } }
                : { searches: empty ? [] : [search], folders: 0 }
            )
          : fail(unavailable)
      case 'frontiers.read': {
        if (input.view === 'list') {
          const count = empty ? 0 : 1
          return ok(readOnly ? { count } : { count, frontiers: empty ? [] : [frontier] })
        }
        if (readOnly || empty || input.frontierId !== frontier.frontierId) {
          return fail(unavailable)
        }
        if (input.view === 'frontier') {
          return ok({
            ...frontier,
            metrics: [costMetric],
            constraints: [],
            advisories: [],
            minimumUnits: 6,
            fixedAt: startedMs,
            providers: 'storybook-providers',
            rows: frontierRows,
            rowCount: frontierRows.length,
            problems: [{ code: 'partition_cannot_choose', subject: 'development' }],
            offset: 0,
            pageSize: 25
          })
        }
        const row = frontierRows.find(({ configuration }) => configuration === input.configuration)
        return input.view === 'entry' && row
          ? ok({
              ...frontier,
              row,
              parent: row.isBaseline ? null : frontierRows[0].name,
              metrics: [costMetric],
              results: [
                {
                  experimentId: experiment.experimentId,
                  decidedAt: finishedMs,
                  outcome: 'eligible',
                  intendedChange: row.isBaseline ? null : experimentPlan.intendedChange,
                  measurements: row.measurements,
                  constraints: [],
                  reasons: [],
                  coverage: { completePairs: 6, plannedPairs: 6, units: 6 }
                }
              ],
              resultCount: 1
            })
          : fail(unavailable)
      }
      case 'deployments.read': {
        if (input.view === 'list') {
          const count = empty ? 0 : 1
          return ok(readOnly ? { count } : { count, deployments: empty ? [] : [deployment] })
        }
        return !readOnly &&
          !empty &&
          input.view === 'deployment' &&
          input.deploymentId === deployment.deploymentId
          ? ok({
              ...deployment,
              qualified: null,
              spentKnownMicros: 220_000,
              unknownOutcomes: 0,
              blockers: [],
              assignments: [
                {
                  unitId: 'release-214',
                  arm: 'shadow',
                  outcome: { kind: 'agree', afterRollback: false }
                }
              ],
              assignmentCount: 1,
              verdicts: [],
              events: [{ type: 'created', at: startedMs, by: 'Desktop app', subject: null }]
            })
          : fail(unavailable)
      }
      case 'selection.read':
        return input.view === 'list'
          ? ok(
              readOnly
                ? { counts: { rules: empty ? 0 : 1 } }
                : {
                    rules: empty ? [] : [selectionRule],
                    isEnabled: selectionEnabled,
                    recommendations: empty ? [] : [selectionDisabled ? pausedRoute : selectedRoute]
                  }
            )
          : fail(unavailable)
      case 'selection.act':
        if (readOnly) {
          return fail(unavailable)
        }
        if (input.action === 'set-enabled' && input.isEnabled !== undefined) {
          selectionEnabled = input.isEnabled
          return ok({ ok: true })
        }
        return input.action === 'recommend'
          ? ok({ recommendation: selectionEnabled && !empty ? selectedRoute : pausedRoute })
          : fail(unavailable)
      default:
        return undefined
    }
  }
}
