import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parse } from 'yaml'
import { compileAggregateExpression } from './pr-aggregate-gate-context.mjs'

const workflows = readdirSync('.github/workflows').flatMap((file) => {
  const workflow = parse(readFileSync(`.github/workflows/${file}`, 'utf8'))
  // Metadata reporting and close-only cleanup are not checks of an open PR.
  return Object.hasOwn(workflow.on ?? {}, 'pull_request') &&
    file !== 'pr-test-loc.yml' &&
    file !== 'ci-closed-pr-caches.yml'
    ? [{ file, workflow }]
    : []
})

function admitted(condition, draft, needs = {}, eventName = 'pull_request', inputs = {}) {
  return (
    compileAggregateExpression(condition ?? 'true', ['github', 'needs', 'inputs'])({
      github: {
        event_name: eventName,
        repository: 'stablyai/orca',
        event: { pull_request: { draft } }
      },
      needs,
      inputs
    }).coerceString() === 'true'
  )
}

it.each(workflows)('$file starts no CI jobs for a draft PR', ({ workflow }) => {
  const needs = Object.fromEntries(
    Object.keys(workflow.jobs).map((id) => [id, { result: 'skipped', outputs: {} }])
  )
  for (const [id, job] of Object.entries(workflow.jobs)) {
    // Jobs without a status function inherit success(), so skipped parents block them.
    if (job.needs && !/\b(?:cancelled|always|success|failure)\(/.test(job.if ?? '')) {
      continue
    }
    expect(admitted(job.if, true, needs), id).toBe(false)
  }
})

it.each(workflows)('$file starts CI when ready and cancels it when drafted', ({ workflow }) => {
  const types = workflow.on.pull_request.types
  expect(types).toEqual(
    expect.arrayContaining([
      'opened',
      'synchronize',
      'reopened',
      'ready_for_review',
      'converted_to_draft'
    ])
  )
  expect(Object.values(workflow.jobs).some((job) => !job.needs && admitted(job.if, false))).toBe(
    true
  )
  const concurrency = workflow.concurrency['cancel-in-progress']
  expect(typeof concurrency === 'boolean' ? concurrency : admitted(concurrency, true)).toBe(true)
})

it.each(workflows)('$file keeps its non-PR entry points eligible', ({ workflow }) => {
  const needs = Object.fromEntries(
    Object.keys(workflow.jobs).map((id) => [id, { result: 'success', outputs: {} }])
  )
  for (const event of Object.keys(workflow.on).filter((name) => name !== 'pull_request')) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      expect(admitted(job.if, true, needs, event), `${event}/${id}`).toBe(
        admitted(job.if, false, needs, event)
      )
    }
  }
})

it('keeps the root and README guards on ready docs-only PRs without another runner', () => {
  const { workflow: prWorkflow } = workflows.find(({ file }) => file === 'pr.yml')
  const detector = prWorkflow.jobs.code_paths
  const eligible = compileAggregateExpression(detector.if ?? 'true', ['github', 'steps', 'needs'])
  expect(admitted(detector.if, true)).toBe(false)
  expect(admitted(prWorkflow.jobs.verify.if, true)).toBe(false)
  for (const shouldRun of ['false', 'true']) {
    expect(
      eligible({
        github: { event_name: 'pull_request', event: { pull_request: { draft: false } } },
        steps: { filter: { outputs: { should_run: shouldRun } } },
        needs: {}
      }).coerceString()
    ).toBe('true')
  }
  expect(detector.needs).toBeUndefined()
  for (const name of ['Reject new root-level files and folders', 'Check README local links']) {
    const step = detector.steps.find((candidate) => candidate.name === name)
    expect(step).toBeDefined()
    expect(step.if).toBeUndefined()
  }
  expect(prWorkflow.jobs.root_directory_guard).toBeUndefined()
})

it('keeps PR compiler checks out of the full benchmark and isolates a manual timing smoke', () => {
  const { workflow } = workflows.find(({ file }) => file === 'ci-diagnostics.yml')
  const command = workflow.jobs.compilers.steps.find((step) =>
    step.run?.includes('benchmark-preflight-compilers.mjs')
  ).run
  const flags = (event_name, inputs) =>
    [...command.matchAll(/\$\{\{(.*?)\}\}/g)]
      .map(([, expression]) =>
        compileAggregateExpression(expression, ['github', 'inputs'])({
          github: { event_name },
          inputs
        }).coerceString()
      )
      .filter(Boolean)
  expect(flags('pull_request', {})).toEqual(['--parity-only'])
  expect(flags('workflow_dispatch', { suite: 'compiler-timing-smoke' })).toEqual(['--timing-smoke'])
  expect(flags('workflow_dispatch', { suite: 'preflight' })).toEqual([])
  const starts = (event, inputs) =>
    Object.entries(workflow.jobs)
      .filter(([, job]) => !job.needs && admitted(job.if, false, {}, event, inputs))
      .map(([name]) => name)
  expect(starts('pull_request', {})).toEqual(['compilers'])
  expect(starts('workflow_dispatch', { suite: 'compiler-timing-smoke' })).toEqual(['compilers'])
  expect(starts('workflow_dispatch', { suite: 'preflight' })).toEqual(['compilers', 'comparisons'])
  for (const suite of workflow.on.workflow_dispatch.inputs.suite.options) {
    if (suite !== 'preflight') {
      expect(starts('workflow_dispatch', { suite }), suite).toHaveLength(1)
    }
  }
})

const packagedStartup = workflows.find(({ file }) => file === 'macos-packaged-startup.yml').workflow

function portableJavascriptBuilds(job) {
  const condition = compileAggregateExpression(packagedStartup.jobs[job].if, [
    'github',
    'needs',
    'inputs'
  ])
  return ({
    event = 'pull_request',
    draft = false,
    head = 'zpyoung/quirky',
    attempt = '1',
    inputs = {}
  } = {}) =>
    condition({
      github: {
        event_name: event,
        repository: 'zpyoung/quirky',
        run_attempt: attempt,
        event:
          event === 'pull_request'
            ? {
                pull_request: {
                  draft,
                  head: { repo: { full_name: head, fork: head !== 'zpyoung/quirky' } }
                }
              }
            : {}
      },
      needs: {},
      inputs
    }).coerceString()
}

it('splits startup JavaScript only for first-attempt own-repo PRs and manual split runs', () => {
  const splits = portableJavascriptBuilds('split-javascript')
  const manual = (trial, module_experiment = false) =>
    splits({ event: 'workflow_dispatch', inputs: { trial, module_experiment } })

  expect(splits()).toBe('true')
  expect(splits({ draft: true })).toBe('false')
  expect(splits({ head: 'contributor/quirky' })).toBe('false')
  expect(splits({ inputs: { module_experiment: true } })).toBe('false')
  expect(splits({ attempt: '2' })).toBe('false')
  expect(manual('split')).toBe('true')
  expect(manual('split', true)).toBe('false')
  expect(manual('current')).toBe('false')
  expect(manual('parallel')).toBe('false')
})

it.each(['candidate-javascript', 'stock-javascript'])(
  'splits %s only for module qualification of first-attempt own-repo PRs',
  (job) => {
    const builds = portableJavascriptBuilds(job)
    const qualify = (options = {}) => builds({ ...options, inputs: { module_experiment: true } })
    const manual = (trial, module_experiment = true) =>
      builds({ event: 'workflow_dispatch', inputs: { trial, module_experiment } })

    expect(qualify()).toBe('true')
    expect(builds()).toBe('false')
    expect(qualify({ draft: true })).toBe('false')
    expect(qualify({ head: 'contributor/quirky' })).toBe('false')
    expect(qualify({ attempt: '2' })).toBe('false')
    expect(manual('candidate-split')).toBe('true')
    expect(manual('candidate-split', false)).toBe('false')
    expect(manual('control')).toBe('false')
  }
)

it('runs every packaged qualification stage exactly once across the parallel lanes', () => {
  const { lane } = packagedStartup.jobs['packaged-startup'].strategy.matrix
  const evaluate = compileAggregateExpression(`toJSON(${lane.replace(/^\$\{\{|\}\}$/g, '')})`, [
    'inputs'
  ])
  const lanes = (inputs) => JSON.parse(evaluate({ inputs }).coerceString())
  const serial = lanes({ module_experiment: true, trial: 'control' })
  const parallel = lanes({ module_experiment: true })
  const stages = (selected) => selected.flatMap((lane) => lane.stages).sort()

  expect(serial).toHaveLength(1)
  expect(new Set(stages(serial)).size).toBe(serial[0].stages.length)
  expect(stages(parallel)).toEqual(stages(serial))
  const shards = parallel.flatMap((lane) => lane.routes ?? []).sort()
  expect(shards).toEqual(shards.map((_, index) => `${index + 1}/${shards.length}`))
  expect(shards.length).toBeGreaterThan(0)

  const conditions = packagedStartup.jobs['packaged-startup'].steps.map((step) => step.if ?? '')
  for (const stage of serial[0].stages.filter((name) => name !== 'stock')) {
    expect(
      conditions.some((condition) => condition.includes(`matrix.lane.stages, '${stage}'`)),
      stage
    ).toBe(true)
  }
  expect(lanes({ module_experiment: false })).toEqual([{ name: 'startup', stages: [] }])
})
