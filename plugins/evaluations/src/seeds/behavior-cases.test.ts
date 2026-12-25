import { createHash } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { areNearDuplicates, caseFingerprint } from '../dataset/case-similarity'
import { verifyCase } from '../dataset/case-verification'
import { evaluationCaseSchema, type EvaluationCase } from '../dataset/evaluation-case'
import { runHiddenTests } from '../dataset/hidden-test-run'
import { BEHAVIOR_CASES } from './behavior-cases'
import pinned from './plugin-list-retry.json'
import { SEED_CASES } from './seed-cases'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open() {
  const datasets = await openDatasetFixture()
  cleanups.push(() => datasets.db.close())
  return datasets
}

it.each(BEHAVIOR_CASES.map((item) => [item.facts.title, item] as const))(
  'proves the case "%s"',
  async (_name, { facts, participant, answers }) => {
    const { workspaces, repositories } = await open()
    const checks = await verifyCase(
      { facts, body: { participant, answers } },
      workspaces,
      repositories
    )
    expect(checks.filter(({ passed }) => !passed)).toEqual([])
    expect(checks.map(({ part }) => part)).toContain(
      facts.label === 'defect' ? 'defect' : 'control'
    )
  }
)

it('covers each category, with every expected change at a line of the changed files', () => {
  const described = ({ facts, answers }: EvaluationCase) =>
    [facts.family, facts.label, answers.behavior?.category, answers.behavior?.expected.length].join(
      ' '
    )
  expect(BEHAVIOR_CASES.map(described)).toEqual([
    'plugin-list-retry defect retry-policy 4',
    'plugin-list-retry clean-control retry-policy 3',
    'listener-failure defect exception-handling 2',
    'listener-failure clean-control exception-handling 1',
    'ipc-sender-guard defect ipc-dispatch 2',
    'ipc-sender-guard clean-control ipc-dispatch 1',
    'moved-function clean-control clean-refactor 0',
    'moved-guard clean-control false-objection 1'
  ])
  const lines = BEHAVIOR_CASES.flatMap(({ participant: { change }, answers }) => {
    const files = change?.kind === 'files' ? change.files : []
    return [...(answers.behavior?.expected ?? []), ...answers.defects].map(({ path, line }) =>
      files
        .find((file) => file.path === path)
        ?.text?.split('\n')
        [(line ?? 0) - 1]?.trim()
    )
  })
  expect(lines.filter((line) => !line || line.length < 3)).toEqual([])
})

/** A recording and a behaviour record find their case by this digest, also after an import. */
it('has its keys in the order that an imported copy has them', () => {
  expect(BEHAVIOR_CASES.map((item) => JSON.stringify(evaluationCaseSchema.parse(item)))).toEqual(
    BEHAVIOR_CASES.map((item) => JSON.stringify(item))
  )
})

it('shares nothing between families that would keep them out of different partitions', () => {
  const all = [...SEED_CASES, ...BEHAVIOR_CASES].map((item) => ({
    family: item.facts.family,
    print: caseFingerprint(item)
  }))
  const related = all.flatMap((one, at) =>
    all
      .slice(at + 1)
      .filter((other) => other.family !== one.family && areNearDuplicates(one.print, other.print))
      .map((other) => `${one.family} ${other.family}`)
  )
  expect(related).toEqual([])
})

it('holds the three versions of the plugin list as Git has them', () => {
  const digests = [pinned.base, pinned.defect, pinned.control].map(({ commit, sha256, text }) => {
    expect(createHash('sha256').update(text).digest('hex')).toBe(sha256)
    return `${commit.slice(0, 8)} ${sha256}`
  })
  expect(digests).toEqual([
    'a6470eca 758c5c7abbbd1e7cee8d5b6025abc62160f9db96b60cd1208844fad686432288',
    '76e2985f a5b64da2bc30ce78a33903b83f3ee3042cf9700b1bdf37a6018d56c45d5483ec',
    'a32536d0 d34184929c8fab8f3cbdf40f295ccaf396948a648a9d952666c2f66ffb8fd3d2'
  ])
})

it('gives no result, and no failure, where the runtime cannot read TypeScript', async () => {
  const { workspaces, repositories } = await open()
  const [retry] = BEHAVIOR_CASES
  if (!retry) {
    throw new Error('Expected a case')
  }
  const command = ['node', '--no-experimental-strip-types', ...retry.answers.command.slice(1)]
  const result = await workspaces.withEvaluatorDirectory((directory) =>
    runHiddenTests(directory, retry.participant, { ...retry.answers, command }, null, repositories)
  )
  expect(result).toMatchObject({ outcome: 'unavailable', reason: 'incomplete_report' })
})
