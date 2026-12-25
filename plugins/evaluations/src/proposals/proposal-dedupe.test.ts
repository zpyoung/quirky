import { expect, it } from 'vitest'
import { diffArtifacts } from '../evidence/artifact-changes'
import {
  CANDIDATE,
  CANDIDATE_ARTIFACT,
  COHORT,
  digest,
  draft,
  EVALUATOR,
  groupsOf,
  harmfulRuns,
  objectiveDraft,
  observation,
  OWNER,
  PARENT,
  PARENT_ARTIFACT,
  proposalFrom,
  SUPPORT_POLICY,
  supportOf
} from './proposal-fixtures'
import { configurationDigest, type CandidateRef } from '../evidence/evidence-records'
import { findConfounders } from './confounders'
import { assessPatternSupport } from './pattern-support'
import { mergeProposal, proposalIdentity, trialIdentity } from './proposal-dedupe'
import { foldProposal } from './proposal-lifecycle'
import { SOURCE_LIMIT, type DraftInput, type Proposal } from './proposal-record'

const TRACER = { kind: 'agent' as const, id: 'trace-analyst' }
const reworded = (changes: Partial<DraftInput> = {}) =>
  draft({
    id: 'proposal-2',
    title: 'Reviewer overlooks late results',
    minimumUnits: 40,
    ...changes
  })
const traceSupport = () => supportOf([...harmfulRuns(), observation('traced')])

const NEWER_PARENT = {
  ...PARENT,
  id: 'feature-r2',
  configuration: {
    ...PARENT.configuration,
    definition: { id: 'feature', revision: 2, digest: digest('8') }
  }
}
const directChange = (candidate: CandidateRef): DraftInput['change'] => ({
  kind: 'direct',
  changeKind: 'reviewer',
  candidate,
  changes: diffArtifacts(PARENT_ARTIFACT, CANDIDATE_ARTIFACT)
})
const onNewerParent = () =>
  proposalFrom({
    draft: reworded({
      parent: NEWER_PARENT,
      change: directChange({
        ...CANDIDATE,
        parentDigest: configurationDigest(NEWER_PARENT.configuration)
      })
    }),
    parent: { current: NEWER_PARENT, artifact: PARENT_ARTIFACT },
    support: supportOf(
      harmfulRuns().map((run) => ({ ...run, inputRevision: NEWER_PARENT.configuration }))
    )
  })
const dismiss = (proposal: ReturnType<typeof proposalFrom>) =>
  foldProposal(proposal, {
    type: 'dismiss',
    eventId: 'dismiss-1',
    actor: OWNER,
    at: 20_000,
    reason: 'We are replacing this stage.'
  }).proposal

const launched = (proposal: Proposal, status: Proposal['status']): Proposal => ({
  ...proposal,
  status,
  history: [
    {
      eventId: 'launch-1',
      eventDigest: digest('1'),
      type: 'launch',
      actor: OWNER,
      at: 20_000,
      from: 'queued',
      to: 'testing'
    }
  ]
})

it('joins one improvement found in failed runs and in traces', () => {
  const first = proposalFrom()
  const second = proposalFrom({
    draft: reworded(),
    proposer: TRACER,
    origin: 'trace-analysis',
    support: traceSupport()
  })
  const { kind, proposal } = mergeProposal([first], second)
  expect(kind).toBe('merged')
  expect(proposal.sources.map(({ origin, state }) => [origin, state])).toEqual([
    ['run-analysis', 'current'],
    ['trace-analysis', 'current']
  ])
  expect(second.trialIdentity).toBe(first.trialIdentity)
  expect(proposal).toMatchObject({ id: first.id, status: 'draft', minimumUnits: 20 })
  expect(proposal.trialIdentity).toBe(trialIdentity(proposal))
})

it('changes nothing when the same job runs again', () => {
  const first = proposalFrom()
  const again = mergeProposal([first], proposalFrom({ draft: reworded(), now: 90_000 }))
  expect(again.kind).toBe('unchanged')
  expect(again.proposal).toBe(first)
})

it('keeps evidence from another input revision apart and visible', () => {
  const first = proposalFrom()
  const newer = onNewerParent()
  expect(newer.identity).toBe(first.identity)
  expect(newer.trialIdentity).not.toBe(first.trialIdentity)
  const { proposal, reasons } = mergeProposal([first], newer)
  expect(proposal.sources.map(({ state }) => state)).toEqual(['current', 'incompatible-revision'])
  expect(proposal.trialIdentity).toBe(first.trialIdentity)
  expect(reasons.map(({ code }) => code)).toEqual(['source_kept_apart'])
})

it('remembers why an improvement was dismissed, on any parent', () => {
  const dismissed = dismiss(proposalFrom())
  for (const incoming of [proposalFrom({ draft: reworded() }), onNewerParent()]) {
    expect(mergeProposal([dismissed], incoming)).toMatchObject({
      kind: 'dismissed-earlier',
      proposal: { id: 'proposal-1', status: 'dismissed' },
      reasons: [{ code: 'dismissed_earlier', subject: 'We are replacing this stage.' }]
    })
  }
})

it('starts over on a new parent once an earlier proposal is gone or launched, whatever came of it', () => {
  const stale = { ...proposalFrom(), status: 'stale' as const }
  const newer = onNewerParent()
  for (const status of ['testing', 'evaluated', 'offered', 'stale'] as const) {
    const tried = launched(proposalFrom(), status)
    expect(mergeProposal([stale, tried], newer).kind).toBe('new')
    expect(mergeProposal([tried], proposalFrom({ draft: reworded() })).kind).toBe('unchanged')
  }
})

it('keeps a dismissal on a new parent after a launch, and can be merged again after a refusal', () => {
  const tried = launched(proposalFrom(), 'testing')
  expect(mergeProposal([dismiss(tried)], onNewerParent()).kind).toBe('dismissed-earlier')
  const refused = foldProposal(tried, {
    type: 'not-started',
    eventId: 'refused-1',
    actor: EVALUATOR,
    at: 20_000,
    planDigest: null
  }).proposal
  expect(refused.status).toBe('authorized')
  const traced = proposalFrom({ draft: reworded(), proposer: TRACER, support: traceSupport() })
  expect(mergeProposal([refused], traced).kind).toBe('merged')
})

it('keeps different improvements separate', () => {
  const direct = proposalFrom()
  const search = proposalFrom({ draft: objectiveDraft() })
  const wider = proposalFrom({
    draft: objectiveDraft({ allowedChanges: [{ kind: 'stage', path: '/stages' }] })
  })
  expect(new Set([direct, search, wider].map(({ identity }) => identity)).size).toBe(3)
  const cheaper = proposalFrom({
    draft: objectiveDraft({
      limits: { costMicros: 1, activeMs: 1, attempts: 1, deadlineAt: 60_000 }
    })
  })
  expect(cheaper.identity).toBe(search.identity)
})

it('sees through a renamed candidate, and tells two pipelines apart', () => {
  const definition = { ...CANDIDATE.configuration.definition, id: 'feature-copy' }
  const configuration = { ...CANDIDATE.configuration, definition }
  const renamed = proposalFrom({
    draft: reworded({ change: directChange({ ...CANDIDATE, configuration }) })
  })
  expect(renamed.identity).toBe(proposalFrom().identity)
  const search = proposalFrom({ draft: objectiveDraft() })
  const parent = {
    ...PARENT,
    configuration: {
      ...PARENT.configuration,
      definition: { ...PARENT.configuration.definition, id: 'bugfix' }
    }
  }
  expect(proposalIdentity({ ...search, parent })).not.toBe(search.identity)
})

it('does not add the same evidence again because an unrelated run arrived', () => {
  const unrelated = observation('unrelated', { cohort: { ...COHORT, projectKey: 'other' } })
  const support = groupsOf([...harmfulRuns(), unrelated])
    .filter(({ cohort }) => cohort.projectKey === COHORT.projectKey)
    .map((group) => assessPatternSupport(group, findConfounders(group, 0.3), SUPPORT_POLICY))[0]
  const first = proposalFrom()
  expect(support?.snapshotDigest).not.toBe(first.sources[0]?.snapshotDigest)
  expect(mergeProposal([first], proposalFrom({ draft: reworded(), support })).kind).toBe(
    'unchanged'
  )
})

it('stops adding sources at a limit', () => {
  const first = proposalFrom()
  const sources = Array.from({ length: SOURCE_LIMIT }, (_, index) =>
    first.sources.map((source) => ({ ...source, sourceId: `source-${index}` }))
  ).flat()
  const full = { ...first, sources }
  expect(mergeProposal([full], proposalFrom({ draft: reworded() }))).toMatchObject({
    kind: 'unchanged',
    reasons: [{ code: 'source_limit_reached' }]
  })
})

it('never reuses the ID of another proposal', () => {
  const stale = { ...proposalFrom(), status: 'stale' as const }
  expect(mergeProposal([stale], proposalFrom())).toMatchObject({
    kind: 'id-conflict',
    proposal: { status: 'stale' }
  })
})

it('adds evidence to the proposal on the same parent first', () => {
  const older = launched(proposalFrom(), 'testing')
  const newer = { ...onNewerParent(), id: 'proposal-3' }
  expect(mergeProposal([older, newer], onNewerParent()).proposal.id).toBe('proposal-3')
})
