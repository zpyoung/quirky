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
  // A job with a status function starts even when a fork or rerun skips the jobs it needs.
  expect(
    Object.values(workflow.jobs).some(
      (job) => (!job.needs || /!cancelled\(\)/.test(job.if)) && admitted(job.if, false)
    )
  ).toBe(true)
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

const chatProof = workflows.find(({ file }) => file === 'chat-workflow-proof.yml').workflow

function portableJavascriptBuilds(job, workflow = packagedStartup) {
  const condition = compileAggregateExpression(workflow.jobs[job].if, ['github', 'needs', 'inputs'])
  return ({
    event = 'pull_request',
    draft = false,
    head = 'zpyoung/quirky',
    attempt = '1',
    branch = 'zpyoung/change',
    inputs = {}
  } = {}) =>
    condition({
      github: {
        event_name: event,
        head_ref: event === 'pull_request' ? branch : '',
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

it.each(['stock-javascript', 'companion-javascript'])(
  'builds %s on Linux only for first attempts of own-repo PRs and matching manual runs',
  (job) => {
    const builds = portableJavascriptBuilds(job)
    const manual = (trial, module_experiment, attempt) =>
      builds({ event: 'workflow_dispatch', attempt, inputs: { trial, module_experiment } })

    for (const inputs of [{}, { module_experiment: true }]) {
      expect(builds({ inputs })).toBe('true')
      expect(builds({ inputs, draft: true })).toBe('false')
      expect(builds({ inputs, head: 'contributor/quirky' })).toBe('false')
      expect(builds({ inputs, attempt: '2' })).toBe('false')
    }
    expect(manual('split', false)).toBe('true')
    expect(manual('split', true)).toBe('false')
    expect(manual('candidate-split', true)).toBe('true')
    expect(manual('candidate-split', false)).toBe('false')
    expect(manual('split', false, '2')).toBe('false')
    expect(manual('candidate-split', true, '2')).toBe('false')
    expect(manual('current', false)).toBe('false')
    expect(manual('control', true)).toBe('false')
    expect(manual('parallel', false)).toBe('false')
  }
)

it.each(['stock-javascript', 'companion-javascript'])(
  'builds the chat proof %s on Linux only when the Mac job will package it',
  (job) => {
    const builds = portableJavascriptBuilds(job, chatProof)
    expect(builds()).toBe('true')
    expect(builds({ draft: true })).toBe('false')
    expect(builds({ head: 'contributor/quirky' })).toBe('false')
    expect(builds({ attempt: '2' })).toBe('false')
    expect(builds({ branch: 'feature/plugin-only-tracker' })).toBe('false')
    expect(builds({ event: 'push' })).toBe('false')
    expect(builds({ event: 'workflow_dispatch' })).toBe('false')
  }
)

it.each([
  ['macos-packaged-startup.yml', packagedStartup, 'packaged-startup'],
  ['chat-workflow-proof.yml', chatProof, 'packaged']
])('%s asks for a Mac once its Linux bundles have runners', (_file, workflow, mac) => {
  const { 'bundle-runners': gate, [mac]: job } = workflow.jobs
  expect(gate.if).toBe(workflow.jobs['stock-javascript'].if)
  expect(gate['runs-on']).toBe('ubuntu-slim')
  expect(job.needs).toBe('bundle-runners')
  for (const result of ['success', 'failure', 'skipped']) {
    expect(admitted(job.if, false, { 'bundle-runners': { result } }), result).toBe(true)
  }
  const waited = job.steps.flatMap(
    (step) => step.env?.PRODUCER ?? step.run?.match(/'[^']+ \/ bundle'/g) ?? []
  )
  expect(waited).toHaveLength(2)
  for (const producer of waited) {
    expect(gate.steps.at(-1).run).toContain(producer)
  }
})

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
