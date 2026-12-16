import { expect, it } from 'vitest'
import { findExactMercuryRebuild, selectMercuryPins } from './mercury-real-owner-rebuild-scope.mjs'

const dir = 'tests/tools/mercury-real-owner/'
const legacy = `${dir}qualified-unsigned-gateway.json`
const combined = `${dir}combined-unsigned-gateway.json`
const tooling = `${dir}fetch-qualified-gateway.sh`

it.each([
  [`M\0${legacy}\0`, ['legacy']],
  [`M\0${combined}\0`, ['combined']],
  [`M\0${combined}\0M\0${legacy}\0`, ['legacy', 'combined']],
  [`M\0${combined}\0M\0${tooling}\0`, ['legacy', 'combined']],
  [`D\0${combined}\0`, ['legacy', 'combined']],
  [undefined, ['legacy', 'combined']]
])(
  'limits rebuild generations only with complete single-pin modification evidence',
  (diff, expected) => {
    expect(selectMercuryPins(diff).map(({ generation }) => generation)).toEqual(expected)
  }
)

const baseSha = 'a'.repeat(40)
const previousSha = 'b'.repeat(40)
const mergeSha = 'c'.repeat(40)
const identity = 'd'.repeat(64)
const repository = { id: 987, full_name: 'zpyoung/quirky' }
const options = {
  repository: repository.full_name,
  runId: '56',
  pr: {
    number: 123,
    base: { repo: repository, ref: 'main', sha: baseSha },
    head: { repo: repository, ref: 'change-mercury' }
  },
  lane: { generation: 'combined', pin: 'combined-unsigned-gateway.json', identity }
}
const run = {
  id: 55,
  run_attempt: 2,
  path: '.github/workflows/mercury-real-owner-rebuild.yml',
  event: 'pull_request',
  status: 'completed',
  conclusion: 'success',
  head_branch: 'change-mercury',
  repository,
  head_repository: repository,
  head_sha: previousSha,
  display_title: `Mercury rebuild PR #123 | base ${baseSha} | merge ${mergeSha}`
}
const step = {
  name: `Rebuild and verify pinned digests (${identity})`,
  status: 'completed',
  conclusion: 'success'
}
const job = {
  run_attempt: 2,
  head_sha: previousSha,
  name: 'pinned combined gateway rebuilds from source to the same digests',
  status: 'completed',
  conclusion: 'success',
  labels: ['macos-15'],
  steps: [step]
}

function evidence({ prior = run, jobs = [job] } = {}) {
  return (path) => {
    if (path.startsWith('/actions/workflows/mercury-real-owner-rebuild.yml/runs?')) {
      return { workflow_runs: [prior] }
    }
    if (path === '/actions/runs/55/attempts/2/jobs?per_page=10') {
      return { jobs }
    }
    throw new Error(`Unrecognized Actions API request: ${path}`)
  }
}

function gitEvidence(head, merge) {
  if (head === previousSha && merge === mergeSha) {
    return {
      parents: [`parent ${baseSha}`, `parent ${previousSha}`],
      headIdentity: identity,
      mergeIdentity: identity
    }
  }
  return undefined
}

it('recognizes a completed successful rebuild of the exact inputs on an earlier push to this PR', async () => {
  expect(await findExactMercuryRebuild(options, evidence(), gitEvidence)).toBe(run.id)
})

it.each([
  { prior: { ...run, id: 56 } },
  { prior: { ...run, event: 'workflow_dispatch' } },
  { prior: { ...run, path: '.github/workflows/other.yml' } },
  { prior: { ...run, display_title: run.display_title.replace('#123', '#124') } },
  { prior: { ...run, head_repository: { id: 1000 } } },
  { prior: { ...run, head_sha: 'e'.repeat(40) } },
  { jobs: [] },
  { jobs: [{ ...job, run_attempt: 1 }] },
  { jobs: [{ ...job, steps: [{ ...step, conclusion: 'skipped' }] }] },
  { jobs: [{ ...job, steps: [{ ...step, name: step.name.replace(identity, 'e'.repeat(64)) }] }] }
])('does not reuse wrong-source, unrelated, or skipped rebuild evidence', async (override) => {
  expect(await findExactMercuryRebuild(options, evidence(override), gitEvidence)).toBeUndefined()
})

it.each([
  { parents: [`parent ${'e'.repeat(40)}`, `parent ${previousSha}`] },
  { parents: [`parent ${baseSha}`, `parent ${'e'.repeat(40)}`] },
  { headIdentity: 'e'.repeat(64) },
  { mergeIdentity: 'e'.repeat(64) }
])('rejects matching job metadata with a different tested source tree', async (override) => {
  const readGit = (head, merge) => ({ ...gitEvidence(head, merge), ...override })
  expect(await findExactMercuryRebuild(options, evidence(), readGit)).toBeUndefined()
})
