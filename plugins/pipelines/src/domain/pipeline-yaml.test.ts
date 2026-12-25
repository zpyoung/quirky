import { expect, it } from 'vitest'
import { parsePipelineYaml, withStageHandoffChange } from './pipeline-yaml'

const copy = (id: string, required = true) => ({
  provider: 'quirky.project-resources',
  id,
  revision: `git:${id}`,
  digest: id.repeat(64),
  required
})
const entry = ({ provider, id, revision, digest, required }: ReturnType<typeof copy>) =>
  [
    `- provider: ${provider}`,
    `  id: ${id}`,
    `  revision: ${revision}`,
    `  digest: ${digest}`,
    `  required: ${required}`
  ]
    .map((line) => `            ${line}\n`)
    .join('')
const pipeline = (handoff: string) => `# the team agreed on this
id: check
name: Check
stages:
  - id: review
    name: Review
    prompt: Review it.
    gate: { kind: approval }
    rounds:
      mode: check-then-fix
      max: 2
      check:
        prompt: Review it.
        handoff:
          policy: clean # reviewers start fresh
${handoff}      fix:
        prompt: Fix it.
`
const REVIEWER = { stageId: 'review', side: 'check' } as const

it('changes the exact copies of one side, and keeps its policy, its order and every comment', () => {
  const before = pipeline(
    `          resources:\n            # agreed in May\n${entry(copy('b'))}${entry(copy('c'))}`
  )
  const after = withStageHandoffChange(before, REVIEWER, {
    resources: [copy('d'), copy('b', false)]
  })
  expect(after).toBe(
    pipeline(
      `          resources:\n            # agreed in May\n${entry(copy('b', false))}${entry(copy('d'))}`
    )
  )
  const { definition, issues } = parsePipelineYaml('check', after!)
  expect(issues).toEqual([])
  expect(definition?.stages[0].rounds).toMatchObject({
    check: { handoff: { policy: 'clean', resources: [copy('b', false), copy('d')] } }
  })
  expect(withStageHandoffChange(after!, REVIEWER, { resources: [] })).toBe(pipeline(''))
  expect(withStageHandoffChange(pipeline(''), REVIEWER, { resources: [copy('b')] })).toBe(
    pipeline(`          resources:\n${entry(copy('b'))}`)
  )
})

it('names no copies for a side without a handoff of its own', () => {
  const change = { resources: [copy('b')] }
  const fixer = { stageId: 'review', side: 'fix' } as const
  expect(withStageHandoffChange(pipeline(''), fixer, change)).toBeNull()
})
