import { expect, it } from 'vitest'
import { artifactChangeProblems, diffArtifacts, type AllowedChange } from './artifact-changes'

const reviewPrompt: AllowedChange = { kind: 'prompt', path: '/stages/id=review/prompt' }
const stage = (id: string, prompt = 'base', gate = 'reviewer') => ({ id, prompt, gate })
const definition = (...stages: ReturnType<typeof stage>[]) => ({ scoring: { floor: 0.9 }, stages })
const base = definition(stage('fix'), stage('review'))
const codes = (after: Parameters<typeof diffArtifacts>[1], allowed = [reviewPrompt]) =>
  artifactChangeProblems(diffArtifacts(base, after), allowed, ['/scoring', '/stages/*/gate']).map(
    ({ code, subject }) => `${code}:${subject}`
  )

it('accepts only the named stage and field, wherever the stage stands', () => {
  expect(codes(definition(stage('fix'), stage('review', 'new')))).toEqual([])
  expect(codes(definition(stage('fix', 'new'), stage('review')))).toEqual([
    'change_not_allowed:/stages/id=fix/prompt'
  ])
})

it('separates a new order from an added or removed stage, which changes the protected gates', () => {
  expect(codes(definition(stage('review'), stage('fix')))).toEqual(['change_not_allowed:/stages'])
  expect(codes(definition(stage('fix'), stage('review'), stage('extra')))).toEqual([
    'protected_path_changed:/stages/id=extra'
  ])
  expect(codes(definition(stage('review')))).toEqual(['protected_path_changed:/stages/id=fix'])
})

it('protects a path from edits to it, below it or of a parent, even under a wider allowance', () => {
  const everything: AllowedChange[] = [
    { kind: 'stage', path: '/stages' },
    { kind: 'stage', path: '/scoring' }
  ]
  expect(codes({ ...base, scoring: { floor: 0.5 } }, everything)).toEqual([
    'protected_path_changed:/scoring/floor'
  ])
  expect(codes(definition(stage('fix'), stage('review', 'base', 'none')), everything)).toEqual([
    'protected_path_changed:/stages/id=review/gate'
  ])
  expect(codes({ scoring: base.scoring }, everything)).toEqual(['protected_path_changed:/stages'])
})
