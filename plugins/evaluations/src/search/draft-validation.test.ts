import { expect, it } from 'vitest'
import { validateDraft } from './draft-validation'
import {
  artifact,
  BASELINE,
  candidateFor,
  digest,
  inputsFor,
  objectiveWith,
  PROTECTED,
  type Artifact
} from './search-scenario.fixture'

type Input = Parameters<typeof validateDraft>[0]

const validate = (content: Artifact, changes: Partial<Input> = {}) =>
  validateDraft({
    ...inputsFor(objectiveWith()),
    draftArtifact: content,
    draft: candidateFor(content),
    protectedInputs: PROTECTED,
    seen: [],
    ...changes
  })
const reasons = (content: Artifact, changes: Partial<Input> = {}) => {
  const validation = validate(content, changes)
  return validation.ok
    ? []
    : validation.reasons.map(({ code, subject }) => [validation.kind, code, subject])
}

it('accepts an allowed change and reports the change it computed itself', () => {
  expect(validate(artifact('check locks'))).toMatchObject({
    ok: true,
    changes: [{ path: '/stages/id=review/prompt', kind: 'replaced' }]
  })
})

it('refuses a draft that edits the scoring rule or a gate', () => {
  expect(reasons(artifact('check locks', { scoring: 'worker-says-so' }))).toEqual([
    ['invalid', 'protected_path_changed', '/scoring']
  ])
  const ungated = { stages: [{ id: 'review', prompt: 'baseline', gate: 'none' }] }
  expect(reasons(artifact('baseline', ungated))).toEqual([
    ['invalid', 'protected_path_changed', '/stages/id=review/gate']
  ])
  const extraStage = { stages: [...BASELINE.stages, { id: 'skip', prompt: '', gate: '' }] }
  expect(reasons(artifact('baseline', extraStage))).toEqual([
    ['invalid', 'protected_path_changed', '/stages/id=skip']
  ])
})

it('refuses changed, missing and extra protected inputs', () => {
  const protectedInputs = { evaluator: digest('0'), permissions: digest('3') }
  expect(reasons(artifact('check locks'), { protectedInputs })).toEqual([
    ['invalid', 'protected_input_changed', 'dataset'],
    ['invalid', 'protected_input_changed', 'evaluator'],
    ['invalid', 'protected_input_changed', 'permissions']
  ])
})

it('names no protected input that the stored state could not hold', () => {
  const named = (names: string[], value: string) => ({
    protectedInputs: { ...PROTECTED, ...Object.fromEntries(names.map((name) => [name, value])) }
  })
  const content = artifact('check locks')
  expect(reasons(content, named(['x'.repeat(1025)], digest('3')))).toEqual([
    ['invalid', 'draft_malformed', null]
  ])
  expect(reasons(content, named(['permissions'], 'not a digest'))).toEqual([
    ['invalid', 'draft_malformed', null]
  ])
  const many = Array.from({ length: 1001 }, (_, index) => `input-${index}`)
  expect(reasons(content, named(many, digest('3')))).toEqual([
    ['invalid', 'draft_change_too_large', null]
  ])
})

it('checks against the frozen baseline, whatever an earlier attempt already changed', () => {
  const step = artifact('check locks', { scoring: 'worker-says-so' })
  const next = artifact('check locks again', { scoring: 'worker-says-so' })
  const seen = [{ attemptId: 'attempt-1', digest: digest('a') }]
  expect(reasons(next, { seen })).toEqual([['invalid', 'protected_path_changed', '/scoring']])
  expect(reasons(next, { baselineArtifact: step })).toContainEqual([
    'invalid',
    'baseline_artifact_mismatch',
    'baseline'
  ])
})

it('recomputes the digest instead of trusting the draft', () => {
  expect(reasons(artifact('check locks'), { draft: candidateFor(artifact('other')) })).toEqual([
    ['invalid', 'candidate_digest_mismatch', 'candidate']
  ])
  expect(reasons(artifact('check locks'), { draft: { score: 1 } })).toEqual([
    ['invalid', 'draft_malformed', null]
  ])
})

it('refuses a capability that the baseline lacks', () => {
  const content = artifact('check locks')
  const draft = { ...candidateFor(content), capabilities: ['read', 'push'] }
  expect(reasons(content, { draft })).toEqual([['invalid', 'capability_requested', 'push']])
})

it('knows an equal artifact under another name', () => {
  const content = artifact('check locks')
  const first = validate(content)
  const seen = first.ok ? [{ attemptId: 'attempt-1', digest: first.digest }] : []
  expect(reasons(content, { seen, draft: candidateFor(content, 'renamed') })).toEqual([
    ['duplicate', 'duplicate_candidate', 'attempt-1']
  ])
  expect(reasons(BASELINE)).toEqual([['duplicate', 'duplicate_candidate', 'baseline']])
})
